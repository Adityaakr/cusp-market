"use client";

/**
 * App navigation. Desktop: a fixed sidebar with the product's sections in four
 * groups, the data source and its controls at the foot, and a slim top bar with
 * the page path and the account. Below desktop: a top bar with the logo, the
 * account and a drawer holding the same groups.
 */
import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useState, type ReactNode } from "react";
import { LogoMark, Wordmark } from "@/components/layout/Logo";
import { CloseIcon, HamburgerIcon } from "@/components/ui/Icons";
import { idFromPathname } from "@/lib/cusp/route-id";
import { media, springDrawer } from "@/lib/tokens";
import { useCusp } from "./cusp";
import { DataSource } from "./DataSource";
import { cx } from "./ui";
import { WalletButton } from "./wallet/WalletButton";
import styles from "./AppNav.module.css";

type NavLink = { label: string; href: string; hint: string };

export const appNavGroups: { label: string; links: NavLink[] }[] = [
  {
    label: "Buy",
    links: [
      { label: "Market", href: "/app", hint: "Open auctions and the curve" },
      { label: "Models", href: "/app/models", hint: "What you can reserve" },
      { label: "Resale", href: "/app/resale", hint: "Claims other buyers list" },
    ],
  },
  {
    label: "Use",
    links: [
      { label: "Portfolio", href: "/app/portfolio", hint: "Bids, claims and orders" },
      { label: "Gateway", href: "/app/gateway", hint: "Keys and requests" },
    ],
  },
  {
    label: "Check",
    links: [
      { label: "Providers", href: "/app/providers", hint: "Records before you pay" },
      { label: "Network", href: "/app/network", hint: "Money in and out" },
    ],
  },
  {
    label: "Supply",
    links: [
      { label: "Provide", href: "/app/provider", hint: "List blocks, post a bond" },
      { label: "Developers", href: "/app/developers", hint: "Model fee share" },
    ],
  },
];

export const appNav = appNavGroups.flatMap((g) => g.links);

function isActive(pathname: string, href: string) {
  if (href === "/app") return pathname === "/app" || pathname.startsWith("/app/blocks");
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** "Market / blk_005c" from the pathname: section label, then any id segment. */
function Crumbs({ pathname }: { pathname: string }) {
  const section = appNav.find((l) => isActive(pathname, l.href));
  const rest = pathname.replace(/^\/app\/?/, "").split("/").filter(Boolean);
  const id = rest.length > 1 ? (idFromPathname(pathname) ?? "") : null;
  // Block and provider pages are one prerendered shell (ShellRoute), so the server only knows the shell's id. The
  // real id is shown once mounted, which keeps the first client render identical to the HTML.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return (
    <ol className={styles.crumbs} aria-label="You are here">
      <li>
        <Link href="/app">CUSP</Link>
      </li>
      {section ? (
        <li>
          {id ? <Link href={section.href}>{section.label}</Link> : <span aria-current="page">{section.label}</span>}
        </li>
      ) : null}
      {id ? (
        <li>
          <span className={styles.crumbId} aria-current="page">
            {mounted ? id : null}
          </span>
        </li>
      ) : null}
    </ol>
  );
}

function Groups({ pathname, onNavigate, idPrefix }: { pathname: string; onNavigate?: () => void; idPrefix: string }) {
  return (
    <>
      {appNavGroups.map((g) => (
        <div key={g.label} className={styles.group}>
          <p className={styles.groupLabel} id={`${idPrefix}-${g.label}`}>
            {g.label}
          </p>
          <ul aria-labelledby={`${idPrefix}-${g.label}`}>
            {g.links.map((link) => {
              const active = isActive(pathname, link.href);
              return (
                <li key={link.href}>
                  <Link
                    className={cx(styles.link, active && styles.linkActive)}
                    href={link.href}
                    aria-current={active ? "page" : undefined}
                    onClick={onNavigate}
                  >
                    <span className={styles.linkLabel}>{link.label}</span>
                    <span className={styles.linkHint}>{link.hint}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </>
  );
}

function Brand(): ReactNode {
  return (
    <div className={styles.brand}>
      <Link href="/" className={styles.logo} aria-label="CUSP home">
        <LogoMark size={24} />
        <Wordmark size={15} />
      </Link>
      <span className={styles.appTag}>app</span>
    </div>
  );
}

export function AppNav() {
  const pathname = usePathname() ?? "/app";
  const [open, setOpen] = useState(false);
  const drawerId = useId();
  const { client } = useCusp();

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
            {client ? (
              <span className={styles.network} title={client.mode === "local" ? "In-memory market in this browser" : "Solana programs via the protocol client"}>
                <span className={cx(styles.networkDot, client.mode === "chain" && styles.networkChain)} />
                {client.mode === "local" ? "local" : "chain"}
              </span>
            ) : null}
            <WalletButton />
            <button
              type="button"
              className={styles.toggle}
              aria-expanded={open}
              aria-controls={drawerId}
              aria-label={open ? "Close menu" : "Open menu"}
              onClick={() => setOpen((v) => !v)}
            >
              {open ? <CloseIcon /> : <HamburgerIcon />}
            </button>
          </div>
        </div>

        <AnimatePresence initial={false}>
          {open ? (
            <motion.nav
              id={drawerId}
              key="drawer"
              aria-label="App"
              className={styles.drawer}
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={springDrawer}
            >
              <div className={styles.drawerInner}>
                <Groups pathname={pathname} onNavigate={() => setOpen(false)} idPrefix="drawer" />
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
