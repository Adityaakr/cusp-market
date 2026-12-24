"use client";

/**
 * Navigation (Framer component KwDT6UVED).
 * Desktop: fixed bar (Main Grey, 2px backdrop blur, bottom border), logo,
 * centred links, primary CTA. Tablet/Phone: logo + hamburger; the drawer opens
 * with a 0.4s spring and reveals each link line by line (y 20, 0.5s ease-out-quart,
 * 0.05s apart). Choosing a link closes the drawer.
 */
import Link from "next/link";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useId, useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { CloseIcon, HamburgerIcon } from "@/components/ui/Icons";
import { devnetNotice, drawerExtraNav, primaryCta, primaryNav } from "@/lib/site";
import { media, springDrawer, tweenLinkReveal } from "@/lib/tokens";
import { EdgeLines } from "./EdgeLines";
import { LogoMark, Wordmark } from "./Logo";
import styles from "./Navigation.module.css";

// Drawer order follows the template: section links, then contact and legal links.
const drawerLinks = [...primaryNav, ...drawerExtraNav];

export function Navigation() {
  const [open, setOpen] = useState(false);
  const drawerId = useId();
  const close = useCallback(() => setOpen(false), []);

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
    <header className={styles.nav} data-open={open || undefined}>
      <EdgeLines />
      <nav className={styles.inner} aria-label="Main">
        <div className={styles.bar}>
          <span className={styles.brandGroup}>
            <Link href="/" className={styles.logo} aria-label="CUSP home" onClick={close}>
              <LogoMark size={27} />
              <Wordmark size={16} />
            </Link>
            <Link href="/status" className={styles.devnet} title={devnetNotice.text} onClick={close}>
              <Badge variant="outline" mono>
                <span className={styles.devnetDot} aria-hidden="true" />
                {devnetNotice.label}
                <span className={styles.devnetText}>· {devnetNotice.text}</span>
              </Badge>
            </Link>
          </span>

          <ul className={styles.links}>
            {primaryNav.map((link) => (
              <li key={link.href + link.label}>
                <Link className={`t-link ${styles.link}`} href={link.href}>
                  {link.label}
                </Link>
              </li>
            ))}
          </ul>

          <div className={styles.cta}>
            <Button href={primaryCta.href}>{primaryCta.label}</Button>
          </div>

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
                {drawerLinks.map((link, i) => (
                  <motion.li
                    key={link.href + link.label}
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ ...tweenLinkReveal, delay: 0.05 + i * 0.05 }}
                  >
                    <Link className={`t-link ${styles.drawerLink}`} href={link.href} onClick={close}>
                      {link.label}
                    </Link>
                  </motion.li>
                ))}
              </ul>
              <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ ...tweenLinkReveal, delay: 0.05 + drawerLinks.length * 0.05 }}
              >
                <Button href={primaryCta.href} onClick={close}>
                  {primaryCta.label}
                </Button>
              </motion.div>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </nav>
    </header>
  );
}
