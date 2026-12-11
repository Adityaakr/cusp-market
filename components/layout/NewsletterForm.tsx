"use client";

/**
 * Footer newsletter form (UI only). There is no backend yet: submitting shows
 * a local confirmation and sends nothing.
 * TODO(backend): wire to a real list provider when one is chosen.
 */
import { useState, type FormEvent } from "react";
import styles from "./Footer.module.css";

export function NewsletterForm() {
  const [sent, setSent] = useState(false);
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setSent(true);
  };
  return (
    <form className={styles.form} onSubmit={onSubmit}>
      <label className="sr-only" htmlFor="footer-email">
        Email address
      </label>
      <input
        id="footer-email"
        className={styles.input}
        type="email"
        name="email"
        required
        placeholder="you@example.com"
        autoComplete="email"
      />
      <button className={styles.join} type="submit">
        {sent ? "Noted" : "Join"}
      </button>
    </form>
  );
}
