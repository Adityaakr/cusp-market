/**
 * Main Button (Framer component MKFq6tLwu).
 * Variants: primary (black fill) and secondary (white fill, black border).
 * Hover: the label rolls up to reveal a second copy, the template's "text roll".
 * Renders a Next <Link> for internal hrefs, <a> for external, <button> otherwise.
 */
import Link from "next/link";
import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from "react";
import styles from "./Button.module.css";

export type ButtonVariant = "primary" | "secondary";

type CommonProps = {
  children: ReactNode;
  variant?: ButtonVariant;
  /** Fixed width in px (hero buttons are 142px), or "full" to fill the parent. */
  width?: number | "full";
  className?: string;
};

type LinkButtonProps = CommonProps & { href: string; onClick?: () => void };
type NativeButtonProps = CommonProps &
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "className"> & { href?: undefined };

export type ButtonProps = LinkButtonProps | NativeButtonProps;

function Label({ children }: { children: ReactNode }) {
  return (
    <span className={styles.roll}>
      <span className={styles.track}>
        <span className={styles.line}>{children}</span>
        <span className={styles.line} aria-hidden="true">
          {children}
        </span>
      </span>
    </span>
  );
}

export function Button(props: ButtonProps) {
  const { children, variant = "primary", width, className } = props;
  const classes = [styles.button, styles[variant], width === "full" ? styles.full : "", className]
    .filter(Boolean)
    .join(" ");
  const style: CSSProperties | undefined = typeof width === "number" ? { width } : undefined;

  if (props.href !== undefined) {
    const { href, onClick } = props;
    const external = /^(https?:|mailto:)/.test(href);
    if (external) {
      return (
        <a className={classes} style={style} href={href} onClick={onClick} target="_blank" rel="noreferrer">
          <Label>{children}</Label>
        </a>
      );
    }
    return (
      <Link className={classes} style={style} href={href} onClick={onClick}>
        <Label>{children}</Label>
      </Link>
    );
  }

  const { children: _c, variant: _v, width: _w, className: _cl, href: _h, type = "button", ...rest } = props;
  return (
    <button className={classes} style={style} type={type} {...rest}>
      <Label>{children}</Label>
    </button>
  );
}
