"""Feature -> data-source family map for TrenchScanner's 365 recorded model inputs.

Built by reading the code that fills each ScoredToken field (repo at 1156b00 / a712d25, read only).
Each family carries the code that computes it, the Helius meter labels that pay for it, and whether
it is Helius-backed. `learner` membership comes from feature_lists.json (dumped from
packages/core/src/curation/features.ts by dump_feature_lists.mts).
"""

FAMILIES = {
    # ---------------- Helius-backed ----------------
    "wallets": dict(
        helius=True,
        what="Empty and Fresh checks on the top holders (token balances of each holder wallet; first activity of each holder)",
        code="scanSignals.ts:332-358 (computeFreshPct over earliestActivityByAddress; emptyWalletReading over holdingsByAddress); "
        "scanJob.ts:3119-3140 (withApiFeature('wallets'): resolveEarliestActivity = getSignaturesForAddress, "
        "resolveWalletHoldings = getTokenAccountsByOwnerV2 + gMA); features.ts:2536-2542",
        meter=["scan/wallets", "entry-fast-path/wallets", "scan/walletBackfill"],
        features=["freshTop10WalletPct", "emptyTop10WalletPct", "freshTopHolderCount", "freshTopHoldersChecked"],
    ),
    "linked": dict(
        helius=True,
        what="Who funded each top-25 holder: linked clusters, same-minute funding, exchange-funded share, bundles, transfers",
        code="scanJob.ts:2583-2597 (withApiFeature('linkedWallets'): startLinkedWalletStage); "
        "scanSignals.ts:469-552, 677-689 (linked, cex, sameTime, bundled); features.ts:94-140, 231-267, 2548-2606",
        meter=["scan/linkedWallets", "entry-fast-path/linkedWallets"],
        features=[
            "linkedWalletPct", "linkedClusterCount", "linkedLargestClusterPct", "linkedCreatorPct",
            "linkedWalletCount", "linkedWalletsChecked", "cexFundedPct", "cexFundedCount", "cexFundedHolders",
            "sameTimeFundedPct", "sameTimeClusterCount", "sameTimeFundedCount", "bundledWalletCount",
            "kolBundledPct", "bundledSupplyPct", "transferredSupplyPct", "transferWalletCount",
        ],
    ),
    "snipers": dict(
        helius=True,
        what="The launch read: block 0/1 buyers, first 25 buyers, bundles, dev buy, washed bundle, snipers among top 10, launch buyers' freshness",
        code="scanJob.ts:2540 (withApiFeature('snipers'): startSniperStage, gTFA + gMA); scanJob.ts:1140-1230 "
        "(withLaunchSnipers, withBlockZero); scanSignals.ts:360 (sniperShareOfTop10); scanJob.ts:3229-3232 "
        "(withApiFeature('launchBuyers'): freshLaunchBuyerPct)",
        meter=["scan/snipers", "entry-fast-path/snipers", "scan/launchBuyers", "entry-fast-path/launchBuyers"],
        features=[
            "blockZeroHeldPct", "blockZeroBuyers", "blockZeroBoughtPct", "blockOneHeldPct", "blockOneBuyers",
            "blockOneBoughtPct", "firstBuyersSupplyPct", "launchBundledBuyers", "devBuySupplyPct",
            "freshLaunchBuyerPct", "firstBuyersSeen", "firstBuyersHolding", "firstBuyersHoldingCut",
            "launchSameSizeWallets", "washSoldPct2", "washRebuyers2", "washHeldPct2", "sniperTop10WalletPct",
            "sniperTopHolderCount", "sniperTopHoldersChecked", "earlyBuyerCount", "earlyBuyerHoldPct",
            "earlyBuyerSoldShare", "devSoldShare", "devInitialBuySol", "devHolding",
        ],
    ),
    "walletBook": dict(
        helius=True,
        what="Hourly wallet risk/win scores (built from the trade tape of called coins) applied to the top holders and first buyers; KOL roster on holders",
        code="scanSignals.ts:776-806 (walletRiskSignals: coinWalletRisk/coinWalletWins); scanSignals.ts:420-434 (kolSignals); "
        "book: walletRiskJob.ts:121 (FROM TokenTradeTape), tradeTapeJob.ts:38-62 (gTFA, 10 credits a page)",
        meter=["trade-tape (shared with the live-tape book readings)"],
        features=[
            "walletRiskTop10Max", "walletRiskScoredTop10", "walletRiskFirstBuyersMean", "walletRiskHighSupplyPct",
            "knownDumperFirstBuyers", "walletWinTop10Max", "walletWinFirstBuyersMean", "walletWinHighSupplyPct",
            "knownWinnerFirstBuyers", "kolTopHolders", "kolTopHolderPct", "kolFirstBuyers",
        ],
    ),
    "liveTapeFlow": dict(
        helius=True,
        what="The coin's newest trades before the decision (a gTFA page kept current by the tape-logs socket): 5m order flow and second-level trade shape",
        code="scanJob.ts:2600-2614 (withApiFeature('liveTape'): startLiveTapeStage); scanJob.ts:3904-3918 (5m flow from the "
        "live tape window, 'on PumpPortal's free tier that is every coin'); scanJob.ts:2941/3943 (tradeShape); "
        "tapeLogsFeed.ts:14-36 (logsSubscribe keeps the page current); features.ts:491-574, 2657-2687",
        meter=["scan/liveTape", "entry-fast-path/liveTape", "stream/holders-curves-burns/tape-logs"],
        features=[
            "uniqueBuyers5m", "buysPerBuyer5m", "avgBuySol5m", "topBuyerShare5m", "newBuyerShare5m",
            "netFlow5mToMcap", "tradesPerMin5m",
            "shapeAgeSec", "shapeTrades", "shapeWholeHistory", "shapeSecSinceTrade", "shapeBuys30s", "shapeBuys1m",
            "shapeSells1m", "shapeBuyers1m", "shapeNetSol30s", "shapeNetSol1m", "shapeMedBuySol30s",
            "shapeMedBuySol1m", "shapeBigBuyShare1m", "shapeTopBuyerShare1m", "shapeBuyAccel30s",
            "shapeSoldOutShare", "shapeTop5HoldShare",
            "shapeBuysPerBuyer2m", "shapeSellShare1m", "shapeSellShare2m", "shapeSellers30s", "shapeFlipShare30s",
            "shapeFlipShare2m", "shapeFlipSol30s", "shapeSameSizeShare1m", "shapeMedBuySol2m",
            "sameSizeGroupWallets", "sameSizeGroupSolShare",
        ],
    ),
    "liveTapeBooks": dict(
        helius=True,
        what="The live page's buyers read through the wallet books (clean winners, Wallet Score, KOLs, flagged wallets, cohorts, buyer mix): needs the live tape AND the trade tape",
        code="scanSignals.ts:700-770 (withLiveFlags: winnerFollow, walletScores, kolTraders, winnerTraders, cohort, flags); "
        "scanJob.ts:2905-2960 (liveFlagsOn / liveTradersOn / liveWalletScoreOn / liveWinnerFollowOn / liveCohortOn / liveBuyerMixOn on livePages)",
        meter=["scan/liveTape + trade-tape"],
        features=[
            "cleanWinnerRecentBuyers", "cleanWinnerRecentShare", "cleanWinnerBuySolShare", "recentBuyersOwn2xMean",
            "recentBuyersRead", "cleanWinnerConvictionMax", "cleanWinnerNetShare", "cleanWinnerSellerShare",
            "walletScoreRecentBuyersMean", "walletScoreRecentBuyersScored", "winnerRecentBuyers", "winnerRecentSellers",
            "kolRecentBuyers", "kolRecentSellers", "flaggedBuyers", "flaggedSellers", "flaggedBuySol", "flaggedSellSol",
            "cohortRecentBuyersPct", "cohortRecentMaxSize", "cohortCreatorLinked", "recentBuyersHoldMean",
            "mixBagLaunchSniperPct", "mixBagFastBotPct", "mixBagRegularPct", "mixBagQuickFlipperPct",
            "mixBagSingleShotPct", "mixBagLatecomerPct", "mixBagSlowHolderPct", "mixBagExitLiquidityPct",
            "mixBagThinPct", "mixBagNewWalletPct", "mixBagWebPct", "mixBagWebCreatorPct", "mixWebBuyers",
            "mixWebSolIn", "mixWebSoldSol", "mixWebCount", "mixWebMaxWallets", "mixFollowerBuyers", "mixDevInWeb",
            "mixPageBuyers", "mixPageComplete",
        ],
    ),
    "curveTape": dict(
        helius=True,
        what="A young Pump.fun coin's bonding-curve path, change by change (accountSubscribe on the curve, gMA seeds/polls/verifies)",
        code="scanJob.ts:3941 (curvePathOf); worker jobs/curveTape.ts:22-60 (stream + RPC polls, labelled curve-tape/* from PR #1498); "
        "features.ts:383-398, 2678-2680",
        meter=["worker-scanner (unlabelled) getMultipleAccounts = curve-tape/*", "stream/holders-curves-burns/curves"],
        features=[
            "curveCoveredSec", "curveRet10sPct", "curveRet30sPct", "curveRet1mPct", "curveRet3mPct", "curveRet5mPct",
            "curveFromHighPct", "curveFromLowPct", "curveSecSinceHigh", "curveNetSol30s", "curveNetSol1m",
            "curveNetSol3m", "curveChanges1m", "curveVolatility1m",
        ],
    ),
    # ---------------- mixed / indirect ----------------
    "holderList": dict(
        helius="mixed",
        what="Top-holder concentration: RugCheck's list, replaced by the chain's top-25 (getTokenLargestAccounts / holder stream balances) when read",
        code="scanSignals.ts:101-123, 151-210 (profileFromSources: rugProfile then withChainHolders); rugcheck.ts:104-121 "
        "(withChainHolders); scanJob.ts:2236-2332 (staleHolderLists, onChainHolders); holderTransfers.ts:155-158 (stream balances)",
        meter=["scan/onChainHolders", "entry-fast-path/onChainHolders", "stream/holders-curves-burns/holders"],
        features=["top10HolderPct", "largestHolderPct", "devWalletPct", "top10WalletsChecked"],
    ),
    "devLaunch": dict(
        helius="indirect",
        what="The creator's and its funder family's earlier launches and how they went (DB book rebuilt hourly)",
        code="devLaunchBook.ts:17-60 (DevLaunchRisk/DevFunderRisk tables); devLaunchRiskJob.ts:96-167 (Token.creator, "
        "CandidateOutcome grades, WalletFunder from the linked reads); no Helius call at decision time",
        meter=[],
        features=[
            "devLaunchRisk", "devLaunchPrior", "devLaunchPriorInBand", "devLaunchPriorGraded", "devLaunchPriorWins",
            "devLaunchFamilyCreators", "devLaunchFamilyLaunches",
        ],
    ),
    # ---------------- not Helius ----------------
    "rugcheckHolders": dict(
        helius=False,
        what="RugCheck's holder count and risk score, and the holder growth built on that count (NOT the holder stream)",
        code="enrich.ts:66-112 (holderCount from the RugCheck profile; growthFrom); rugcheck.ts:452 (report.totalHolders); "
        "features.ts:2503-2535 (rugReading)",
        meter=[],
        features=["holderCount", "holderGrowthPct", "holderGrowth10mPct", "riskScore", "pathHolderSlope10m"],
    ),
    "jupiter": dict(
        helius=False,
        what="Jupiter's seconds-old quote: fresh price gap, 5m/1h stats, holder count",
        code="features.ts:2740-2771 (freshQuoteFeatures: freshGapPct is Jupiter's price over the scan price, line 2755); clockFeatures.ts:37-55",
        meter=[],
        features=[
            "freshGapPct", "jup5mPriceChangePct", "jup1hPriceChangePct", "jup5mBuyVolumeUsd", "jup5mSellVolumeUsd",
            "jup5mBuyVolumeShare", "jup5mVolumeToMcap", "jup5mBuys", "jup5mSells", "jup5mTraders", "jup5mNetBuyers",
            "jup5mHolderChange", "jup1hHolderChange", "jupHolderCount", "jupPx5mFullPct", "jupPx1hFullPct",
            "jupVolPerMin5m", "jupVolPerMin5mKnown", "freshQuoteAgeSec", "decisionMcapUsd",
        ],
    ),
    "tokensage": dict(helius=False, what="TokenSage narrative reads (ns*)", code="narrativeFeatures.ts; features.ts:1188-1203", meter=[], features=["__ns__"]),
    "dexMarket": dict(
        helius=False,
        what="DexScreener/GeckoTerminal market figures and the clock-honest readings built on them",
        code="features.ts:2511-2528 (scored.* from the market refresh); clockFeatures.ts:37-55; marketSource.ts",
        meter=[],
        features=[
            "mcapUsd", "liquidityUsd", "volume24hUsd", "volumeToMcapRatio", "buys24h", "sells24h", "buyRatio24h",
            "priceChange5mPct", "priceChange1hPct", "priceChange6hPct", "priceChange24hPct", "volume5mUsd",
            "volume1hUsd", "buys1h", "sells1h", "buyRatio1h", "volume1hToMcapRatio", "volumeAccel", "buys5m",
            "sells5m", "buyRatio5m", "liquidityToMcapRatio", "volume5mToMcapRatio", "graduated", "dexBoosted",
            "hasTwitter", "hasTelegram", "hasWebsite", "hasDescription", "pairAgeMinutes", "ageMinutes", "ageSource",
            "mktSource", "volPerMin5m", "volPerMin24h", "tradesPerMin24h", "px5mFullPct", "px1hFullPct",
            "pxSincePairPct", "pxSincePairPerMin", "launchAgeMinutes", "bandDwellShare", "minutesSinceFirstInBand",
        ],
    ),
    "pricePath": dict(
        helius=False,
        what="The scan's own price tape (path*), market context (mkt*), clock (ctx*)",
        code="scanJob.ts:3929-3940 (pricePath.observe/features on the scan price); marketContext.ts; features.ts:1964-1990",
        meter=[],
        features=[
            "pathRet1mPct", "pathRet5mPct", "pathRet15mPct", "pathRet30mPct", "pathDrawdown15mPct",
            "pathDrawdown60mPct", "pathGreenShare10m", "pathMinutesSinceHigh60m", "pathObservedMinutes",
            "pathGapMinutes", "pathSpan15mMin", "pathSpan30mMin", "pathRet15mPerMin", "pathRet30mPerMin",
            "mktBaseRate1hPct", "mktBaseRate6hPct", "mktLaunchesPerHour", "mktInBandCount", "ctxHourSin",
            "ctxHourCos", "ctxWeekend",
        ],
    ),
    "other": dict(
        helius=False,
        what="Legacy score parts, text scores, Pump.fun facts (livestream, pre-bond, launchpad), relaunch siblings",
        code="features.ts:2638-2643; scanJob.ts:2376-2437 (preBond via Pump.fun/DexScreener, relaunch via DB)",
        meter=[],
        features=[
            "scoreMomentum", "scoreHolderHealth", "scoreAge", "scoreNarrative", "scoreTotal", "scoreNarrativeV2",
            "narrativeTagCount", "textCopycatRisk", "textNarrativeStrength", "textMemeAppeal", "textScamSignals",
            "livestreamLive", "livestreamViewers", "preBondSeconds", "launchpadStonks", "relaunchSiblings",
            "relaunchSiblingPeakMcapUsd",
        ],
    ),
}

HELIUS_PURE = ["wallets", "linked", "snipers", "walletBook", "liveTapeFlow", "liveTapeBooks", "curveTape"]


def family_of(name: str) -> str:
    if name.startswith("ns"):
        return "tokensage"
    for fam, spec in FAMILIES.items():
        if name in spec["features"]:
            return fam
    return "UNMAPPED"
