import Link from "next/link";
import type { ReactNode } from "react";
import styles from "./Owner.module.css";

/** Header of the Cash2ETH owner pages. */
export function OwnerChrome({ active, children }: { active: "treasury" | "officer"; children: ReactNode }) {
  return (
    <div className={styles.app}>
      <header className={styles.bar}>
        <span className={styles.brand}>Cash2ETH</span>
        <nav className={styles.nav} aria-label="Owner">
          <Link href="/treasury" className={`${styles.navLink} ${active === "treasury" ? styles.navActive : ""}`} aria-current={active === "treasury" ? "page" : undefined}>
            Treasury
          </Link>
          <Link href="/officer" className={`${styles.navLink} ${active === "officer" ? styles.navActive : ""}`} aria-current={active === "officer" ? "page" : undefined}>
            Credit Officer
          </Link>
        </nav>
      </header>
      <main className={styles.main}>{children}</main>
    </div>
  );
}
