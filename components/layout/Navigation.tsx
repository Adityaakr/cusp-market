"use client";

/**
 * Navigation in the CUSP system: a boxed bar. The logo sits in an ink block, each link is a cell between 1px rules,
 * and the app CTA is a lime block flush right. Tablet and phone: logo, CTA and a menu cell; the drawer lists the links
 * as ruled rows. Escape, a link or growing to desktop closes it.
 */
import Link from "next/link";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { type ReactNode, useCallback, useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { CloseIcon, HamburgerIcon } from "@/components/ui/Icons";
import { agentsCta, drawerExtraNav, primaryCta, primaryNav } from "@/lib/site";
import { media } from "@/lib/tokens";
import { LogoMark, Wordmark } from "./Logo";
import styles from "./Navigation.module.css";

// Drawer order follows the template: the agents hub first, then section links, then legal links.
const drawerLinks = [agentsCta, ...primaryNav, ...drawerExtraNav];

/**
 * A home-section link ("/#agents") is a plain anchor: the browser then scrolls to the section itself, smoothly on the
 * home page (globals.css offsets it by the bar's height) and after the load from any other page. Next's client
 * navigation reached "/" with the hash dropped and stayed at the top, so these links went nowhere.
 */
function NavLink({ href, ...rest }: { href: string; className: string; onClick?: () => void; children: ReactNode }) {
  return href.startsWith("/#") ? <a href={href} {...rest} /> : <Link href={href} {...rest} />;
}

export function Navigation() {
  const [open, setOpen] = useState(false);
  const drawerId = useId();
  const close = useCallback(() => setOpen(false), []);
  const reduce = useReducedMotion();

  // Close on Escape and when the viewport grows to desktop.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    const mq = window.matchMedia(media.desktop);
    const onChange = () => mq.matches && close();
    window.addEventListener("keydown", onKey);
    mq.addEventListener("change", onChange);
    return () => {
      window.removeEventListener("keydown", onKey);
      mq.removeEventListener("change", onChange);
    };
  }, [open, close]);

  return (
    <header className={styles.nav} data-site="" data-open={open || undefined}>
      <nav className={styles.bar} aria-label="Main">
        <Link href="/" className={styles.logo} aria-label="CUSP home" onClick={close}>
          <LogoMark size={24} tone="white" />
          <Wordmark size={15} tone="white" />
        </Link>

        <ul className={styles.links}>
          {primaryNav.map((link) => (
            <li key={link.href + link.label}>
              <NavLink className={styles.link} href={link.href}>
                {link.label}
              </NavLink>
            </li>
          ))}
        </ul>

        <span className={styles.spacer} />

        <Link className={styles.agents} href={agentsCta.href} onClick={close}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M2.5 4l3.5 4-3.5 4M8 12.5h5.5" stroke="currentColor" strokeWidth="1.5" />
          </svg>
          {agentsCta.label}
        </Link>

        <Link className={styles.cta} href={primaryCta.href} onClick={close}>
          {primaryCta.label}
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M3 8h9.5M8.5 4l4 4-4 4" stroke="currentColor" strokeWidth="1.5" />
          </svg>
        </Link>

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
      </nav>

      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            id={drawerId}
            key="drawer"
            className={styles.drawer}
            initial={reduce ? false : { opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, y: -8 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
          >
            <ul className={styles.drawerLinks}>
              {drawerLinks.map((link) => (
                <li key={link.href + link.label}>
                  <NavLink className={styles.drawerLink} href={link.href} onClick={close}>
                    {link.label}
                  </NavLink>
                </li>
              ))}
            </ul>
            <div className={styles.drawerCta}>
              <Button href={primaryCta.href} variant="primary" width="full" arrow plain onClick={close}>
                {primaryCta.label}
              </Button>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </header>
  );
}
