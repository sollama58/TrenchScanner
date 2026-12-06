import "./bootstrap-env.js"; // must run before any @trenchscanner/core import - see file comment
import {
  loadEnv,
  setWinTargetRule,
  createLogger,
  installApiUsageMeter,
  nameApiHost,
  startEventLoopWatch,
  startProcessHeartbeat,
  startWinnerBookHarvest,
} from "@trenchscanner/core";
import { buildServer } from "./server.js";
import { pauseRemovedPartnerWebhooks } from "./routes/statsWebhook.js";

const logger = createLogger("api");

/**
 * Under the 90-second grace period between SIGTERM and SIGKILL (render.yaml's
 * maxShutdownDelaySeconds): Pro trades in flight are resent for up to DRAIN_MAX_MS (75s,
 * routes/proTrade.ts) before the process goes, and the other onClose hooks get the rest.
 */
const SHUTDOWN_DEADLINE_MS = 85_000;

const INSECURE_DEFAULT_JWT_SECRET = "dev-insecure-default-jwt-secret-change-me";
/** .env.example's placeholder: long enough to pass the schema's 32-character minimum. */
const EXAMPLE_JWT_SECRET = "change-me-to-a-random-64-char-hex-string";

async function main() {
  const env = loadEnv();
  setWinTargetRule(env.WIN_TARGET_RULE);
  // Counts every outside call for Admin > API usage (on-demand live prices, burn checks, chart
  // candles, Telegram), before the server builds any client.
  if (env.TOKENSAGE_API_URL) nameApiHost(env.TOKENSAGE_API_URL, "tokensage");
  const stopApiUsageMeter = installApiUsageMeter({ processName: "api" });
  // A held event loop (every request waiting on one synchronous step) is logged with its length.
  startEventLoopWatch();
  // Its memory and stalls, every minute, for GET /stats/ops/processes (core's processHeartbeat.ts).
  startProcessHeartbeat({ name: "api", role: "api" });

  // The server wallet's secret belongs on the trader only: the api must never be able to spend.
  if (env.TRADING_SERVER_WALLET_SECRET_KEY) {
    throw new Error(
      "TRADING_SERVER_WALLET_SECRET_KEY is set on the api. Remove it: it belongs on trenchscanner-trader only.",
    );
  }

  if (env.JWT_SECRET === INSECURE_DEFAULT_JWT_SECRET || env.JWT_SECRET === EXAMPLE_JWT_SECRET) {
    if (process.env.NODE_ENV === "production") {
      // A guessable JWT_SECRET lets anyone forge session cookies for any user - unlike most
      // misconfiguration, this is worth refusing to boot over rather than just logging a warning.
      throw new Error(
        "JWT_SECRET is unset or still a placeholder while NODE_ENV=production. Set a real JWT_SECRET before deploying.",
      );
    }
    logger.warn("JWT_SECRET is unset or a placeholder - insecure. Fine for local dev, never for production.");
  }

  const app = await buildServer(env);

  // Render (and most PaaS providers) assign the port to listen on via $PORT for web services;
  // API_PORT is only a fallback for local dev where nothing sets that.
  const port = Number(process.env.PORT) || env.API_PORT;
  await app.listen({ port, host: "0.0.0.0" });
  logger.info("api listening", { port });
  // The winner book's one-off harvest on the Analyst key, which only the API holds (user ask
  // 2026-12-06; core's wallets/winnerBookHarvest.ts): every graded coin's top traders, stored for
  // good before the key expires on 2026-12-31, within the key's day less the chart's reserve.
  const stopHarvest =
    env.COINGECKO_ANALYST_API_KEY && env.COINGECKO_ANALYST_HARVEST
      ? startWinnerBookHarvest({
          apiKey: env.COINGECKO_ANALYST_API_KEY,
          perMinute: env.COINGECKO_ANALYST_HARVEST_PER_MINUTE,
          dailyCredits: env.COINGECKO_ANALYST_DAILY_CREDITS,
          chartReserve: env.COINGECKO_ANALYST_HARVEST_CHART_RESERVE,
          walletPnlTop: env.COINGECKO_ANALYST_WALLET_PNL_TOP,
        })
      : null;
  // A partner taken out of STATS_PARTNER_TOKENS loses its webhook along with its reads.
  void pauseRemovedPartnerWebhooks(env).catch((err: unknown) =>
    logger.warn("partner webhook sweep failed", { error: String(err) }),
  );

  // Render stops an instance with SIGTERM on every deploy and restart, then kills it outright
  // after its grace period. Node's default for SIGTERM is to exit on the spot, which cut every
  // in-flight request and skipped the onClose hooks (the buffered view stamps never flushed).
  // The deadline keeps a stuck hook from outliving that grace period.
  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info("shutting down", { signal });
    setTimeout(() => {
      logger.error("shutdown deadline passed - exiting anyway", { deadlineMs: SHUTDOWN_DEADLINE_MS });
      process.exit(1);
    }, SHUTDOWN_DEADLINE_MS).unref();
    Promise.all([app.close(), stopHarvest?.()]).then(
      () => stopApiUsageMeter().finally(() => process.exit(0)),
      (err: unknown) => {
        logger.error("error during shutdown", { error: String(err) });
        process.exit(1);
      },
    );
  };
  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));
  // Node 22 ends the process on an unhandled rejection, taking every in-flight request and the
  // warm report caches with it. Every known fire-and-forget path catches its own, as in the
  // worker (apps/worker/src/index.ts), so one reaching here is a bug in a side path: logged.
  process.on("unhandledRejection", (reason) => {
    logger.error("unhandled promise rejection", {
      error: reason instanceof Error ? reason.stack : String(reason),
    });
  });
}

main().catch((err) => {
  logger.error("fatal startup error", { error: err instanceof Error ? err.stack : String(err) });
  process.exit(1);
});
