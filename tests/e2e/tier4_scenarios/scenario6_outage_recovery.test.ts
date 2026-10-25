import { describe, it } from "../helpers/testHarness";
import { expect } from "../helpers/assertions";
import { getDbErrorParser, getUriParser } from "../helpers/contractLoaders";

describe("Tier 4 - Scenario 6: Database Outage & Authentication Error Recovery", () => {
  it("Executes workflow: outage detected -> classified as network -> user updates host/port -> recovery confirmed", async () => {
    const parse = await getDbErrorParser();
    const uriParse = await getUriParser();

    // Step 1: Initial failed connection attempt to dead host
    const badUri = "postgres://user:pass@dead-host.internal:5432/app";
    const parsedBadUri = uriParse(badUri);
    expect(parsedBadUri?.host).toBe("dead-host.internal");

    // Network timeout / connection refused
    const failureMsg = `getaddrinfo ENOTFOUND ${parsedBadUri?.host}`;
    const parsedError = parse(failureMsg, "postgres");

    expect(parsedError.category).toBe("network");
    expect(parsedError.userMessageFallback).toMatch(/connect/i);
    expect(parsedError.actionableHintFallback).toMatch(/host|port|network/i);

    // Step 2: User fixes host to failover replica
    const failoverUri = "postgres://user:pass@replica-host.internal:5432/app";
    const parsedGoodUri = uriParse(failoverUri);

    expect(parsedGoodUri?.host).toBe("replica-host.internal");
    expect(parsedGoodUri?.port).toBe(5432);

    // Step 3: Second error simulation: wrong password on replica
    const authFailureMsg = 'FATAL: password authentication failed for user "user"';
    const parsedAuthError = parse(authFailureMsg, "postgres");

    expect(parsedAuthError.category).toBe("auth");
    expect(parsedAuthError.userMessageFallback).toMatch(/authentication/i);
    expect(parsedAuthError.actionableHintFallback).toMatch(/password|credentials/i);

    // Step 4: User updates password -> healthy connection established
    const healthyUri = "postgres://user:corrected_secret@replica-host.internal:5432/app";
    const healthyParsed = uriParse(healthyUri);
    expect(healthyParsed?.password).toBe("corrected_secret");
  });
});
