"use client";

/** The owner's passkey vault: create it once, see whether it exists; the owner address hides behind "Advanced". */
import { useEffect, useRef, useState } from "react";
import { createVault, vaultInfo, VaultError, type VaultInfo } from "@/lib/passkey/vault";
import styles from "./Owner.module.css";

export type VaultApi = { info: () => Promise<VaultInfo>; create: () => Promise<{ address: string; mode: string }> };

const defaultApi: VaultApi = { info: () => vaultInfo(), create: () => createVault() };

export function VaultPanel({ api = defaultApi, onChange }: { api?: VaultApi; onChange?: (info: VaultInfo) => void }) {
  const [info, setInfo] = useState<VaultInfo | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  // A parent's inline callback must not re-run the effect (it would poll the vault on every render).
  const changed = useRef(onChange);
  useEffect(() => {
    changed.current = onChange;
  }, [onChange]);

  useEffect(() => {
    let live = true;
    api
      .info()
      .then((i) => {
        if (!live) return;
        setInfo(i);
        changed.current?.(i);
      })
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [api]);

  async function create() {
    setBusy(true);
    setError(undefined);
    try {
      await api.create();
      const i = await api.info();
      setInfo(i);
      changed.current?.(i);
    } catch (e) {
      setError(e instanceof VaultError || e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={styles.card} aria-label="Your passkey">
      <div className={styles.row}>
        <h2 className={styles.cardTitle} style={{ margin: 0 }}>
          Your passkey
        </h2>
        <span className={styles.spacer} />
        {info?.exists && (
          <button type="button" className={styles.button} onClick={() => setAdvanced((a) => !a)} aria-expanded={advanced}>
            Advanced
          </button>
        )}
      </div>
      {info === undefined && !error && <p className={styles.muted}>Checking this device…</p>}
      {info && !info.exists && (
        <div className={styles.section}>
          <p className={styles.muted}>
            Approvals are signed with a passkey on this device (Face ID, fingerprint or device PIN). Nothing leaves the
            device except the signature.
          </p>
          <div>
            <button type="button" className={`${styles.button} ${styles.primary}`} onClick={create} disabled={busy}>
              {busy ? "Waiting for your passkey…" : "Create passkey"}
            </button>
          </div>
        </div>
      )}
      {info?.exists && (
        <div className={styles.section}>
          <p>Ready. You will be asked for your passkey when you approve or cancel.</p>
          {info.mode === "session" && (
            <p className={styles.notice} role="note">
              This browser cannot keep the key behind your passkey, so the vault lasts for this browser session only.
            </p>
          )}
          {advanced && (
            <p className={styles.small}>
              Owner address: <span className={styles.mono}>{info.address}</span>
            </p>
          )}
        </div>
      )}
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
