"use client";

/**
 * App navigation. Desktop: a fixed sidebar with a Developer / Provider switch, that side's pages, the Network and
 * Account groups, and the data source and account at the foot; a slim top bar with the page path, the command bar
 * button and sign-in. Below desktop: a top bar with the logo, sign-in and a drawer holding the same groups.
 */
import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useId, useState } from "react";
import { LogoMark, Wordmark } from "@/components/layout/Logo";
import { CloseIcon, HamburgerIcon } from "@/components/ui/Icons";
import { media, springDrawer } from "@/lib/tokens";
import { openCommandBar } from "./CommandBar";
import { DataSource } from "./DataSource";
import { cx, Segmented } from "./ui";
import { ThemeToggle } from "./theme";
import { WalletButton } from "./wallet/WalletButton";
import { useHydrated } from "./useRouteId";
import styles from "./AppNav.module.css";

type NavLink = { label: string; href: string; match?: (p: string) => boolean };
type Mode = "developer" | "provider";

const DEVELOPER: NavLink[] = [
  { label: "Overview", href: "/app", match: (p) => p === "/app" },
  { label: "Playground", href: "/app/playground" },
  { label: "Activity", href: "/app/activity", match: (p) => p.startsWith("/app/activity") || p.startsWith("/app/receipts") },
  { label: "Credits", href: "/app/credits" },
  { label: "API keys", href: "/app/keys" },
  { label: "Agents", href: "/app/agents" },
];

const PROVIDER: NavLink[] = [
  { label: "Activity", href: "/app/provider", match: (p) => p === "/app/provider" },
  { label: "Nodes", href: "/app/provider/nodes" },
  { label: "Earnings", href: "/app/provider/earnings" },
  { label: "Referrals", href: "/app/provider/referrals" },
];

const NETWORK: NavLink[] = [
  { label: "Models", href: "/app/models", match: (p) => p === "/app/models" || (p.startsWith("/app/models/") && !p.startsWith("/app/models/fund")) },
  { label: "Leaderboard", href: "/app/leaderboard", match: (p) => p.startsWith("/app/leaderboard") || p.startsWith("/app/providers") },
  { label: "Network", href: "/app/network" },
  { label: "Stats", href: "/stats" },
  { label: "Status", href: "/app/status" },
  { label: "Model fund", href: "/app/models/fund" },
  { label: "What is new", href: "/app/whats-new" },
];

const ACCOUNT: NavLink[] = [
  { label: "Settings", href: "/app/settings" },
  { label: "Help & docs", href: "/app/help" },
];

/** Pages that exist in this build; links to the rest are left out until they land. */
const BUILT = new Set(["/app", "/stats", "/app/playground", "/app/models", "/app/settings", "/app/provider", "/app/provider/nodes", "/app/provider/earnings", "/app/provider/referrals", "/app/keys", "/app/credits", "/app/activity", "/app/leaderboard", "/app/network", "/app/status", "/app/agents"]);

const groupsFor = (mode: Mode) =>
  [
    { label: mode === "developer" ? "Developer" : "Provider", links: mode === "developer" ? DEVELOPER : PROVIDER },
    { label: "Network", links: NETWORK },
    { label: "Account", links: ACCOUNT },
  ].map((g) => ({ ...g, links: g.links.filter((l) => BUILT.has(l.href)) }));

export const allLinks = [...DEVELOPER, ...PROVIDER, ...NETWORK, ...ACCOUNT];

function isActive(pathname: string, l: NavLink) {
  return l.match ? l.match(pathname) : pathname === l.href || pathname.startsWith(`${l.href}/`);
}

function modeOf(pathname: string): Mode {
  return pathname.startsWith("/app/provider") && !pathname.startsWith("/app/providers") ? "provider" : "developer";
}

function Crumbs({ pathname }: { pathname: string }) {
  const section = allLinks.find((l) => isActive(pathname, l));
  // Below a section: the rest of the path under the section's own link, or the last segment when the section
  // matches another prefix (Leaderboard also covers /app/providers/<id>).
  // The id part is shown only after hydration: id pages are prerendered shells whose HTML was rendered for `_`.
  const hydrated = useHydrated();
  const deeper =
    hydrated && section && pathname !== section.href
      ? decodeURIComponent(pathname.startsWith(`${section.href}/`) ? pathname.slice(section.href.length + 1) : (pathname.split("/").pop() ?? ""))
      : null;
  return (
    <ol className={styles.crumbs} aria-label="You are here">
      <li>
        <Link href="/app">CUSP</Link>
      </li>
      {section ? <li>{deeper ? <Link href={section.href}>{section.label}</Link> : <span aria-current="page">{section.label}</span>}</li> : null}
      {deeper ? (
        <li>
          <span className={styles.crumbId} aria-current="page">
            {deeper}
          </span>
        </li>
      ) : null}
    </ol>
  );
}

function ModeSwitch({ mode }: { mode: Mode }) {
  const router = useRouter();
  return (
    <div className={styles.mode}>
      <Segmented
        label="Side"
        value={mode}
        onChange={(m) => router.push(m === "provider" ? "/app/provider" : "/app")}
        options={[
          { value: "developer", label: "Developer" },
          { value: "provider", label: "Provider" },
        ]}
      />
    </div>
  );
}

function NavLink({ href, label, active, onNavigate }: { href: string; label: string; active: boolean; onNavigate?: () => void }) {
  return (
    <Link className={cx(styles.link, active && styles.linkActive)} href={href} aria-current={active ? "page" : undefined} onClick={onNavigate}>
      <span className={styles.linkLabel}>{label}</span>
    </Link>
  );
}

function ProviderNavLink(props: { href: string; label: string; active: boolean; onNavigate?: () => void }) {
  const provider = useSearchParams().get("provider");
  return <NavLink {...props} href={provider ? `${props.href}?provider=${encodeURIComponent(provider)}` : props.href} />;
}

function Groups({ pathname, onNavigate, idPrefix }: { pathname: string; onNavigate?: () => void; idPrefix: string }) {
  return (
    <>
      {groupsFor(modeOf(pathname)).map((g) =>
        g.links.length ? (
          <div key={g.label} className={styles.group}>
            <p className={styles.groupLabel} id={`${idPrefix}-${g.label}`}>
              {g.label}
            </p>
            <ul aria-labelledby={`${idPrefix}-${g.label}`}>
              {g.links.map((link) => {
                const active = isActive(pathname, link);
                return (
                  <li key={link.href}>
                    {link.href.startsWith("/app/provider") ? (
                      // A provider looked up by address stays in view across the provider pages.
                      <Suspense fallback={<NavLink href={link.href} label={link.label} active={active} onNavigate={onNavigate} />}>
                        <ProviderNavLink href={link.href} label={link.label} active={active} onNavigate={onNavigate} />
                      </Suspense>
                    ) : (
                      <NavLink href={link.href} label={link.label} active={active} onNavigate={onNavigate} />
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null,
      )}
    </>
  );
}

function Brand() {
  return (
    <div className={styles.brand}>
      <Link href="/" className={styles.logo} aria-label="CUSP home">
        <LogoMark size={24} tone="current" />
        <Wordmark size={15} />
      </Link>
      <span className={styles.appTag}>app</span>
    </div>
  );
}

function CommandButton() {
  return (
    <button type="button" className={styles.command} onClick={openCommandBar} aria-label="Open the command bar">
      <span className={styles.commandText}>Ask or jump to…</span>
      <kbd className={styles.kbd}>⌘K</kbd>
    </button>
  );
}

export function AppNav() {
  const pathname = usePathname() ?? "/app";
  const [open, setOpen] = useState(false);
  const drawerId = useId();
  const mode = modeOf(pathname);

  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const mq = window.matchMedia(media.desktop);
    const onChange = () => mq.matches && setOpen(false);
    window.addEventListener("keydown", onKey);
    mq.addEventListener("change", onChange);
    return () => {
      window.removeEventListener("keydown", onKey);
      mq.removeEventListener("change", onChange);
    };
  }, [open]);

  return (
    <>
      <aside className={styles.sidebar} aria-label="App">
        <Brand />
        <ModeSwitch mode={mode} />
        <nav className={styles.groups} aria-label="Sections">
          <Groups pathname={pathname} idPrefix="side" />
        </nav>
        <div className={styles.foot}>
          <DataSource variant="sidebar" />
          <Link href="/" className={styles.siteLink}>
            Back to the site <span aria-hidden="true">↗</span>
          </Link>
        </div>
      </aside>

      <header className={styles.topbar} data-open={open || undefined}>
        <div className={styles.topInner}>
          <div className={styles.topBrand}>
            <Brand />
          </div>
          <Crumbs pathname={pathname} />
          <div className={styles.right}>
            <CommandButton />
            <ThemeToggle className={styles.themeToggle} />
            <WalletButton />
            <button type="button" className={styles.toggle} aria-expanded={open} aria-controls={drawerId} aria-label={open ? "Close menu" : "Open menu"} onClick={() => setOpen((v) => !v)}>
              {open ? <CloseIcon /> : <HamburgerIcon />}
            </button>
          </div>
        </div>

        <AnimatePresence initial={false}>
          {open ? (
            <motion.nav id={drawerId} key="drawer" aria-label="App" className={styles.drawer} initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={springDrawer}>
              <div className={styles.drawerInner}>
                <ModeSwitch mode={mode} />
                <Groups pathname={pathname} onNavigate={() => setOpen(false)} idPrefix="drawer" />
                {/* On a phone the search and theme controls leave the bar for room; they live here instead. */}
                <div className={styles.drawerTools}>
                  <button
                    type="button"
                    className={styles.drawerSearch}
                    onClick={() => {
                      setOpen(false);
                      openCommandBar();
                    }}
                  >
                    Ask or jump to…
                  </button>
                  <ThemeToggle className={styles.drawerTheme} />
                </div>
                <Link className={styles.siteLink} href="/" onClick={() => setOpen(false)}>
                  Back to the site <span aria-hidden="true">↗</span>
                </Link>
              </div>
            </motion.nav>
          ) : null}
        </AnimatePresence>
      </header>
    </>
  );
}
