import { useEffect, type ComponentType } from "react";
import type { User } from "../api";
import type { Tab } from "../routes";
import { AdminReportsBadge } from "./AdminReportsBadge";
import { PortfolioWidget } from "./PortfolioWidget";
import { SETTINGS_ACCOUNT_ID, WalletMenu } from "./WalletMenu";
import {
  BookIcon,
  BubblesIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  ExternalIcon,
  FlameIcon,
  LockIcon,
  LogoMark,
  LogoutIcon,
  WalletIcon,
} from "./Icons";

export interface SidebarTab {
  id: Tab;
  label: string;
  Icon: ComponentType<{ size?: number }>;
}

/** Our other sites, which the page footer used to carry (Ember redesign, user ask 2026-12-08). */
export const SIDEBAR_LINKS = [
  {
    label: "Asyl",
    sub: "Wallet-link explorer",
    href: "https://asyl.trenchscanner.app",
    title: "Open Asyl, the wallet-link explorer, in a new tab",
    Icon: BubblesIcon,
  },
  {
    label: "HolDEX",
    sub: "Holder book",
    href: "https://holdex.live",
    title: "Open HolDEX in a new tab",
    Icon: BookIcon,
  },
  {
    label: "alonisthe.dev",
    sub: "The builder",
    href: "https://alonisthe.dev",
    title: "Open alonisthe.dev in a new tab",
    Icon: FlameIcon,
  },
] as const;

/**
 * The site's navigation (Ember redesign, user ask 2026-12-08): the tabs down the left, then a
 * portfolio card, our other sites, the wallet with its sign-out, and the legal links. A fixed
 * column on a desktop; on a tablet or phone a drawer the top bar's menu button opens. A desktop
 * can fold the column to an icon rail (user ask 2026-12-08); the drawer is always full width.
 */
export function Sidebar({
  tabs,
  tab,
  goTo,
  guest,
  user,
  open,
  onClose,
  onConnect,
  onSettings,
  onPortfolio,
  portfolioOpen,
  onSignOut,
  panelId,
  collapsed,
  onToggleCollapsed,
}: {
  tabs: readonly SidebarTab[];
  tab: Tab;
  goTo: (tab: Tab) => void;
  /** Looking around without a wallet: the tabs that need one are locked. */
  guest: boolean;
  user: User | null;
  /** The drawer is open (tablet and phone). */
  open: boolean;
  onClose: () => void;
  onConnect: () => void;
  onSettings: (sectionId: string) => void;
  /** Pro Mode only: opens the Portfolio page. */
  onPortfolio?: () => void;
  portfolioOpen: boolean;
  onSignOut: () => void;
  /** The open tab's panel, which the selected tab controls. */
  panelId: string;
  /** Desktop only: folded to the icon rail (sidebarPref.ts remembers it). */
  collapsed: boolean;
  onToggleCollapsed: () => void;
}) {
  // Escape closes the drawer, as it closes any other panel over the page.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const pick = (id: Tab) => {
    goTo(id);
    onClose();
  };

  return (
    <>
      {open && <div className="sb-scrim" onClick={onClose} aria-hidden />}
      <aside className={`sidebar${open ? " open" : ""}${collapsed ? " collapsed" : ""}`} aria-label="Site">
        <div className="sb-top">
          <a
            className="brand sb-brand"
            href="#"
            onClick={(e) => {
              e.preventDefault();
              pick("live");
            }}
          >
            <LogoMark size={32} />
            <span className="brand-name">TrenchScanner</span>
          </a>
          <button
            type="button"
            className="icon-btn sb-fold"
            onClick={onToggleCollapsed}
            aria-label={collapsed ? "Expand the sidebar" : "Collapse the sidebar"}
            aria-expanded={!collapsed}
            title={collapsed ? "Expand the sidebar" : "Collapse the sidebar"}
          >
            {collapsed ? <ChevronRightIcon size={18} /> : <ChevronLeftIcon size={18} />}
          </button>
          <button type="button" className="icon-btn sb-close" onClick={onClose} aria-label="Close the menu">
            <CloseIcon size={18} />
          </button>
        </div>

        <nav className="sb-nav" aria-label="Sections">
          <div role="tablist" aria-orientation="vertical">
            {tabs.map(({ id, label, Icon }) => {
              // Live, Models and the Lighthouse work read-only without a wallet; the rest are saved to one.
              const locked = guest && id !== "live" && id !== "model" && id !== "lighthouse";
              return (
                <button
                  key={id}
                  id={`tab-${id}`}
                  type="button"
                  role="tab"
                  aria-selected={tab === id}
                  aria-controls={tab === id ? panelId : undefined}
                  aria-disabled={locked || undefined}
                  className={`sb-tab${tab === id ? " on" : ""}${locked ? " locked" : ""}`}
                  title={locked ? `Connect a wallet to use ${label}` : collapsed ? label : undefined}
                  onClick={() => pick(id)}
                >
                  {locked ? <LockIcon size={16} /> : <Icon size={17} />}
                  <span className="sb-tab-label">{label}</span>
                  {id === "admin" && <AdminReportsBadge />}
                </button>
              );
            })}
          </div>
        </nav>

        <PortfolioWidget
          guest={guest}
          onOpen={
            onPortfolio
              ? () => {
                  onPortfolio();
                  onClose();
                }
              : undefined
          }
          onConnect={onConnect}
          onSettings={() => {
            onSettings(SETTINGS_ACCOUNT_ID);
            onClose();
          }}
        />
        {portfolioOpen && <span className="sr-only">Portfolio is open</span>}

        <div className="sb-spacer" />

        <nav className="sb-links" aria-label="Our other sites">
          <span className="sb-eyebrow">More from us</span>
          {SIDEBAR_LINKS.map(({ label, href, title, Icon }) => (
            <a
              key={label}
              className="sb-link"
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              title={title}
            >
              <Icon size={15} />
              <span>{label}</span>
              <ExternalIcon size={12} />
            </a>
          ))}
        </nav>

        <div className="sb-account">
          {user ? (
            <>
              <WalletMenu
                user={user}
                onSettings={(id) => {
                  onSettings(id);
                  onClose();
                }}
                onPortfolio={onPortfolio}
                portfolioOpen={portfolioOpen}
                onSignOut={onSignOut}
              />
              <button
                type="button"
                className="sb-pill-btn sb-signout"
                onClick={onSignOut}
                title={user.signInMethod === "privy" ? "Log out of this browser" : "Disconnect this wallet"}
              >
                <LogoutIcon size={14} />
                <span className="sb-signout-label">
                  {user.signInMethod === "privy" ? "Log out" : "Sign out"}
                </span>
              </button>
            </>
          ) : (
            <button
              type="button"
              className="sb-pill-btn sb-connect"
              onClick={onConnect}
              title={collapsed ? "Connect wallet" : undefined}
            >
              <WalletIcon size={15} />
              <span className="sb-connect-label">Connect wallet</span>
            </button>
          )}
        </div>
        <p className="sb-legal">
          Research, not financial advice. Memecoins can go to zero in minutes. <a href="/legal.html">Legal</a>{" "}
          · <a href="/privacy.html">Privacy</a>
        </p>
      </aside>
    </>
  );
}
