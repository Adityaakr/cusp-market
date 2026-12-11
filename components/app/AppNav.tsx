"use client";

/**
 * App navigation, built like the site's Navigation (fixed Main Grey bar, 2px
 * blur, edge lines, drawer below desktop) with the product's sections, the
 * data-source pill and the wallet.
 */
import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { EdgeLines } from "@/components/layout/EdgeLines";
import { LogoMark, Wordmark } from "@/components/layout/Logo";
import { CloseIcon, HamburgerIcon } from "@/components/ui/Icons";
import { media, springDrawer, tweenLinkReveal } from "@/lib/tokens";
import { useCusp } from "./cusp";
import { cx } from "./ui";
import { WalletButton } from "./wallet/WalletButton";
import styles from "./AppNav.module.css";

export const appNav = [
  { label: "Models", href: "/app/models" },
  { label: "Market", href: "/app" },
  { label: "Resale", href: "/app/resale" },
  { label: "Portfolio", href: "/app/portfolio" },
  { label: "Gateway", href: "/app/gateway" },
  { label: "Providers", href: "/app/providers" },
  { label: "Network", href: "/app/network" },
  { label: "Provide", href: "/app/provider" },
  { label: "Developers", href: "/app/developers" },
];

function isActive(pathname: string, href: string) {
  if (href === "/app") return pathname === "/app" || pathname.startsWith("/app/blocks");
  return pathname === href || pathname.startsWith(`${href}/`);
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
    <header className={styles.nav} data-open={open || undefined}>
      <EdgeLines />
      <nav className={styles.inner} aria-label="App">
        <div className={styles.bar}>
          <div className={styles.brand}>
            <Link href="/" className={styles.logo} aria-label="CUSP home">
              <LogoMark size={27} />
              <Wordmark size={16} />
            </Link>
            <span className={styles.appTag}>app</span>
          </div>

          <ul className={styles.links}>
            {appNav.map((link) => {
              const active = isActive(pathname, link.href);
              return (
                <li key={link.href}>
                  <Link className={cx("t-link", styles.link, active && styles.linkActive)} href={link.href} aria-current={active ? "page" : undefined}>
                    {active ? (
                      <motion.span layoutId="app-nav-pill" className={styles.pill} transition={{ type: "spring", duration: 0.45, bounce: 0.12 }} />
                    ) : null}
                    <span className={styles.linkLabel}>{link.label}</span>
                  </Link>
                </li>
              );
            })}
          </ul>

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
            <motion.div
              id={drawerId}
              key="drawer"
              className={styles.drawer}
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={springDrawer}
            >
              <ul className={styles.drawerLinks}>
                {appNav.map((link, i) => (
                  <motion.li
                    key={link.href}
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ ...tweenLinkReveal, delay: 0.05 + i * 0.05 }}
                  >
                    <Link
                      className={cx("t-link", styles.drawerLink, isActive(pathname, link.href) && styles.drawerActive)}
                      href={link.href}
                      onClick={() => setOpen(false)}
                    >
                      {link.label}
                    </Link>
                  </motion.li>
                ))}
                <motion.li
                  initial={{ opacity: 0, y: 20 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ ...tweenLinkReveal, delay: 0.05 + appNav.length * 0.05 }}
                >
                  <Link className={cx("t-link", styles.drawerLink, styles.drawerSite)} href="/" onClick={() => setOpen(false)}>
                    Back to site
                  </Link>
                </motion.li>
              </ul>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </nav>
    </header>
  );
}
