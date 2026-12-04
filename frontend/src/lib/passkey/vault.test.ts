import { privateKeyToAccount } from "viem/accounts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  UNLOCK_MS,
  VaultError,
  aesKeyFromPrf,
  createVault,
  decryptPrivateKey,
  encryptPrivateKey,
  fromBase64Url,
  lock,
  toBase64Url,
  unlock,
  vaultInfo,
  type SessionKeyStore,
  type VaultDeps,
  type VaultRecord,
} from "./vault";

const KEY = `0x${"4c".repeat(32)}` as const;
const prf = (byte: number) => new Uint8Array(32).fill(byte);

function memoryStorage() {
  let rec: VaultRecord | undefined;
  return { get: async () => rec, put: async (r: VaultRecord) => void (rec = r), clear: async () => void (rec = undefined), peek: () => rec };
}

function memorySession(): SessionKeyStore & { value: string | null } {
  const s = { value: null as string | null, get: () => s.value, set: (v: string) => void (s.value = v), clear: () => void (s.value = null) };
  return s;
}

/** A fake platform authenticator: fixed credential id, PRF output derived from a per-device secret. */
function fakeCredentials(opts: { prf: boolean; prfAtCreate?: boolean; secret?: number }) {
  const rawId = new Uint8Array([1, 2, 3, 4]).buffer;
  const ext = (withResult: boolean) => () => (opts.prf ? { prf: { enabled: true, ...(withResult ? { results: { first: prf(opts.secret ?? 7) } } : {}) } } : {});
  return {
    create: vi.fn(async () => ({ rawId, getClientExtensionResults: ext(opts.prfAtCreate ?? false) }) as unknown as Credential),
    get: vi.fn(async () => ({ rawId, getClientExtensionResults: () => (opts.prf ? { prf: { results: { first: prf(opts.secret ?? 7) } } } : {}) }) as unknown as Credential),
  };
}

function deps(credentials: ReturnType<typeof fakeCredentials>, now = { t: 1_000 }) {
  const storage = memoryStorage();
  const session = memorySession();
  const d: VaultDeps = { credentials, storage, session, now: () => now.t };
  return { d, storage, session, now };
}

beforeEach(() => lock());

describe("encrypt / decrypt", () => {
  it("round-trips with the key derived from the same PRF output", async () => {
    const enc = await encryptPrivateKey(await aesKeyFromPrf(prf(9)), KEY);
    expect(enc.ciphertext).not.toContain("4c4c");
    expect(await decryptPrivateKey(await aesKeyFromPrf(prf(9)), enc.ciphertext, enc.iv)).toBe(KEY);
  });

  it("refuses a different PRF output", async () => {
    const enc = await encryptPrivateKey(await aesKeyFromPrf(prf(9)), KEY);
    await expect(decryptPrivateKey(await aesKeyFromPrf(prf(8)), enc.ciphertext, enc.iv)).rejects.toThrow(VaultError);
  });

  it("base64url round-trips", () => {
    const b = new Uint8Array([251, 255, 0, 62, 63]);
    expect(Array.from(fromBase64Url(toBase64Url(b)))).toEqual(Array.from(b));
  });
});

describe("vault with PRF", () => {
  it("creates, then unlocks with the same passkey and caches for five minutes", async () => {
    const creds = fakeCredentials({ prf: true });
    const { d, storage, now } = deps(creds);
    const { address, mode } = await createVault(d);
    expect(mode).toBe("prf");
    expect(storage.peek()).toMatchObject({ address, mode: "prf", credentialId: "AQIDBA" });
    expect(JSON.stringify(storage.peek())).not.toContain("4c4c");
    expect(await vaultInfo(d)).toEqual({ exists: true, address, mode: "prf" });

    const account = await unlock(d);
    expect(account.address).toBe(address);
    const calls = creds.get.mock.calls.length;
    await unlock(d);
    expect(creds.get.mock.calls.length).toBe(calls); // cached
    now.t += UNLOCK_MS + 1;
    await unlock(d);
    expect(creds.get.mock.calls.length).toBe(calls + 1);
  });

  it("uses the PRF output returned at creation when there is one", async () => {
    const creds = fakeCredentials({ prf: true, prfAtCreate: true });
    const { d } = deps(creds);
    await createVault(d);
    expect(creds.get).not.toHaveBeenCalled();
  });

  it("another passkey's PRF output cannot open it", async () => {
    const { d } = deps(fakeCredentials({ prf: true, secret: 7 }));
    await createVault(d);
    const other = { ...d, credentials: fakeCredentials({ prf: true, secret: 8 }) };
    await expect(unlock(other)).rejects.toThrow(/cannot open/);
  });

  it("can adopt an existing owner key (the treasury setup key) instead of generating one", async () => {
    const creds = fakeCredentials({ prf: true });
    const { d, storage } = deps(creds);
    const { address } = await createVault(d, { privateKey: KEY });
    expect(address).toBe(privateKeyToAccount(KEY).address);
    expect(JSON.stringify(storage.peek())).not.toContain("4c4c");
    expect((await unlock(d)).address).toBe(address);
  });

  it("refuses a malformed owner key before any passkey prompt", async () => {
    const creds = fakeCredentials({ prf: true });
    const { d } = deps(creds);
    await expect(createVault(d, { privateKey: "0x1234" as `0x${string}` })).rejects.toThrow(/32-byte/);
    expect(creds.create).not.toHaveBeenCalled();
  });

  it("refuses a second vault on the same device", async () => {
    const { d } = deps(fakeCredentials({ prf: true }));
    await createVault(d);
    await expect(createVault(d)).rejects.toThrow(/already exists/);
  });
});

describe("vault without PRF (session fallback)", () => {
  it("still needs a passkey assertion, and ends with the browser session", async () => {
    const creds = fakeCredentials({ prf: false });
    const { d, session } = deps(creds);
    const { address, mode } = await createVault(d);
    expect(mode).toBe("session");
    expect(session.value).toBeTruthy();
    expect((await unlock(d)).address).toBe(address);
    expect(creds.get).toHaveBeenCalledTimes(1);
    lock();
    session.clear();
    await expect(unlock(d)).rejects.toThrow(/session ended/);
  });
});

describe("errors", () => {
  it("turns storage and WebAuthn failures into VaultError", async () => {
    const creds = fakeCredentials({ prf: true });
    const { d } = deps(creds);
    const broken = { ...d, storage: { get: async () => Promise.reject(new Error("blocked")), put: async () => {}, clear: async () => {} } };
    await expect(vaultInfo(broken)).rejects.toThrow(/reading the vault failed: blocked/);
    creds.create.mockRejectedValueOnce(new Error("NotAllowedError"));
    await expect(createVault(d)).rejects.toThrow(VaultError);
    await expect(unlock(d)).rejects.toThrow(/no vault/);
  });
});
