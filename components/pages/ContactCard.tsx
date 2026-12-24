"use client";

/**
 * Contact: who to tell what on the left, a form on the right. The form is UI only: there is no backend yet, so
 * submitting sends nothing and says so.
 * TODO(backend): wire to a real destination once one is chosen.
 */
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import styles from "./ContactCard.module.css";

export const contactCopy = {
  eyebrow: "Get in touch",
  heading: "Tell us which side you’re on",
  body: "Developers: which open models do you call, and how much each month? Providers: what engine and hardware would you run cusp-node on? Model developers: which Hugging Face repo is yours?",
  statusLabel: "Network",
  status: "Solana",
} as const;

const fields = [
  { name: "name", label: "Full name", type: "text", placeholder: "Your name", autoComplete: "name" },
  { name: "email", label: "Email address", type: "email", placeholder: "you@example.com", autoComplete: "email" },
  { name: "subject", label: "Subject", type: "text", placeholder: "Developer, provider or model developer?", autoComplete: "off" },
] as const;

export function ContactCard() {
  const [submitted, setSubmitted] = useState(false);
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setSubmitted(true);
  };

  return (
    <div className={styles.surface}>
      <div className={styles.details}>
        <div className={styles.copy}>
          <p className={styles.label}>{contactCopy.eyebrow}</p>
          <h2 className={styles.heading}>{contactCopy.heading}</h2>
          <p className={styles.body}>{contactCopy.body}</p>
        </div>
        <div className={styles.status}>
          <p className={styles.label}>{contactCopy.statusLabel}</p>
          <p className={styles.network}>{contactCopy.status}</p>
        </div>
      </div>

      <form className={styles.form} onSubmit={onSubmit} aria-describedby="contact-note">
        {fields.map((field) => (
          <label key={field.name} className={styles.field}>
            <span className={styles.fieldLabel}>{field.label}</span>
            <input
              className={styles.input}
              type={field.type}
              name={field.name}
              placeholder={field.placeholder}
              autoComplete={field.autoComplete}
              required
            />
          </label>
        ))}
        <label className={styles.field}>
          <span className={styles.fieldLabel}>Message</span>
          <textarea
            className={`${styles.input} ${styles.textarea}`}
            name="message"
            placeholder="Your models, monthly inference spend or hardware…"
            required
          />
        </label>
        <Button type="submit" variant="primary" arrow className={styles.submit}>
          Send
        </Button>
        <p id="contact-note" className={styles.note} role="status">
          {submitted
            ? "Thanks. This form is not connected yet, so nothing was sent."
            : "This form is not connected yet: submitting sends nothing."}
        </p>
      </form>
    </div>
  );
}
