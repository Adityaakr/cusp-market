/**
 * Button in the CUSP system: square, 44px tall (the touch minimum).
 * Variants: primary (ink fill with the red finish-line edge, the main action), accent (timing-red fill, rare),
 * secondary (raised paper with a hairline frame), outline (1px ink frame). Optional trailing arrow that nudges right on hover.
 * Renders a Next <Link> for internal hrefs, <a> for external, <button> otherwise.
 */
import Link from "next/link";
import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from "react";
import styles from "./Button.module.css";

export type ButtonVariant = "primary" | "accent" | "secondary" | "outline";

type CommonProps = {
  children: ReactNode;
  variant?: ButtonVariant;
  /** Fixed width in px, or "full" to fill the parent. */
  width?: number | "full";
  /** Trailing arrow. */
  arrow?: boolean;
  /** Without the red edge. */
  plain?: boolean;
  className?: string;
};

type LinkButtonProps = CommonProps & { href: string; onClick?: () => void; "aria-haspopup"?: "dialog" };
type NativeButtonProps = CommonProps &
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "className"> & { href?: undefined };

export type ButtonProps = LinkButtonProps | NativeButtonProps;

function Label({ children, arrow }: { children: ReactNode; arrow?: boolean }) {
  return (
    <>
      <span className={styles.label}>{children}</span>
      {arrow ? (
        <svg className={styles.arrow} width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M3 8h9.5M8.5 4l4 4-4 4" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      ) : null}
    </>
  );
}

export function Button(props: ButtonProps) {
  const { children, variant = "primary", width, className, arrow, plain } = props;
  const classes = [styles.button, styles[variant], width === "full" ? styles.full : "", plain ? styles.plain : "", className]
    .filter(Boolean)
    .join(" ");
  const style: CSSProperties | undefined = typeof width === "number" ? { width } : undefined;

  if (props.href !== undefined) {
    const { href, onClick } = props;
    const external = /^(https?:|mailto:)/.test(href);
    if (external) {
      return (
        <a className={classes} style={style} href={href} onClick={onClick} target="_blank" rel="noreferrer">
          <Label arrow={arrow}>{children}</Label>
        </a>
      );
    }
    return (
      <Link className={classes} style={style} href={href} onClick={onClick} aria-haspopup={props["aria-haspopup"]}>
        <Label arrow={arrow}>{children}</Label>
      </Link>
    );
  }

  const { children: _c, variant: _v, width: _w, className: _cl, href: _h, arrow: _a, plain: _p, type = "button", ...rest } = props;
  return (
    <button className={classes} style={style} type={type} {...rest}>
      <Label arrow={arrow}>{children}</Label>
    </button>
  );
}
