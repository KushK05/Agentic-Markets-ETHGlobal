import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { VaultPanel, type VaultApi } from "./VaultPanel";

const ADDRESS = "0x1234567890abcdef1234567890ABCDEF12345678";

describe("VaultPanel", () => {
  it("offers to create a passkey, then hides the address behind Advanced", async () => {
    let exists = false;
    const api: VaultApi = {
      info: vi.fn(async () => (exists ? { exists: true as const, address: ADDRESS as `0x${string}`, mode: "prf" as const } : { exists: false as const })),
      create: vi.fn(async () => {
        exists = true;
        return { address: ADDRESS, mode: "prf" };
      }),
    };
    render(<VaultPanel api={api} />);
    await userEvent.click(await screen.findByRole("button", { name: "Create passkey" }));
    expect(await screen.findByText(/Ready/)).toBeInTheDocument();
    expect(screen.queryByText(ADDRESS)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Advanced" }));
    expect(screen.getByText(ADDRESS)).toBeInTheDocument();
  });

  it("says when the vault is session-only, and shows errors", async () => {
    const api: VaultApi = {
      info: async () => ({ exists: true, address: ADDRESS as `0x${string}`, mode: "session" }),
      create: async () => Promise.reject(new Error("never")),
    };
    render(<VaultPanel api={api} />);
    expect(await screen.findByRole("note")).toHaveTextContent(/this browser session only/);

    const failing: VaultApi = { info: async () => ({ exists: false }), create: async () => Promise.reject(new Error("The operation was cancelled")) };
    render(<VaultPanel api={failing} />);
    await userEvent.click(await screen.findByRole("button", { name: "Create passkey" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The operation was cancelled");
  });

  it("can protect the treasury's existing owner key with the new passkey", async () => {
    const create = vi.fn(async () => ({ address: ADDRESS, mode: "prf" }));
    const api: VaultApi = { info: async () => ({ exists: false }), create };
    render(<VaultPanel api={api} />);
    await userEvent.click(await screen.findByRole("button", { name: "Advanced" }));
    await userEvent.type(screen.getByLabelText("Owner key from the treasury setup"), `0x${"4c".repeat(32)}`);
    await userEvent.click(screen.getByRole("button", { name: "Use this key" }));
    expect(create).toHaveBeenCalledWith(`0x${"4c".repeat(32)}`);
  });
});
