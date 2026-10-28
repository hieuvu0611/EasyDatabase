// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CredentialMigrationAlert } from "./CredentialMigrationAlert";

describe("CredentialMigrationAlert", () => {
  it("warns about unencrypted legacy data until migration succeeds", () => {
    const { rerender } = render(<CredentialMigrationAlert deferred />);
    expect(screen.getByText("Credential migration delayed")).toBeInTheDocument();
    expect(screen.getByText(/remains unencrypted/)).toBeInTheDocument();
    rerender(<CredentialMigrationAlert deferred={false} />);
    expect(screen.queryByText("Credential migration delayed")).not.toBeInTheDocument();
  });
});
