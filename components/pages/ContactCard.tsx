"use client";

/**
 * Contact card (Framer "Contact form" on /contact-us): who to tell what on the
 * left, a form on the right. The form is UI only: there is no backend yet, so
 * submitting sends nothing and says so.
 * TODO(backend): wire to a real destination once one is chosen.
 */
import { useState, type FormEvent } from "react";
import { Eyebrow } from "@/components/ui/Eyebrow";
import hero from "./InnerHero.module.css";
import styles from "./ContactCard.module.css";

export const contactCopy = {
  eyebrow: "get in touch",
  heading: "Tell us which side you’re on",
  body: "Developers: which open models do you call, and how much each month? Providers: what engine and hardware would you run cusp-node on? Model developers: which Hugging Face repo is yours?",
  statusLabel: "network",
  status: "Solana devnet, test tokens",
} as const;

const fields = [
  { name: "name", label: "Full Name", type: "text", placeholder: "Your name", autoComplete: "name" },
  { name: "email", label: "Email Address", type: "email", placeholder: "you@example.com", autoComplete: "email" },
  { name: "subject", label: "Subject", type: "text", placeholder: "Developer, provider or model developer?", autoComplete: "off" },
] as const;

export function ContactCard() {
  const [submitted, setSubmitted] = useState(false);
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setSubmitted(true);
  };

  return (
    <div className={`${hero.surfaceCard} ${styles.surface}`}>
      <div className={styles.details}>
        <div className={styles.copy}>
          <Eyebrow>{contactCopy.eyebrow}</Eyebrow>
          <h2 className="t-title-28">{contactCopy.heading}</h2>
          <p className={`t-body-16 ${styles.body}`}>{contactCopy.body}</p>
        </div>
        <div className={styles.status}>
          <Eyebrow>{contactCopy.statusLabel}</Eyebrow>
          <p className="t-title-24">{contactCopy.status}</p>
        </div>
      </div>

      <form className={styles.form} onSubmit={onSubmit} aria-describedby="contact-note">
        {fields.map((field) => (
          <label key={field.name} className={styles.field}>
            <span className="t-body-14">{field.label}</span>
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
          <span className="t-body-14">Message</span>
          <textarea
            className={`${styles.input} ${styles.textarea}`}
            name="message"
            placeholder="Your model, monthly inference spend or idle capacity…"
            required
          />
        </label>
        <button type="submit" className={styles.submit}>
          Submit
        </button>
        <p id="contact-note" className={`t-body-12 ${styles.note}`} role="status">
          {submitted
            ? "Thanks. This form is not connected yet, so nothing was sent."
            : "This form is not connected yet: submitting sends nothing."}
        </p>
      </form>
    </div>
  );
}
