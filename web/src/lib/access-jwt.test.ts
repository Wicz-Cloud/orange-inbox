import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type JWTPayload } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { verifyAccessEmail } from "./access-jwt";

const config = { teamDomain: "https://team.cloudflareaccess.com", aud: "app-aud" };
type Keys = Awaited<ReturnType<typeof generateKeyPair>>;
let good: Keys;
let attacker: Keys;
let jwks: ReturnType<typeof createLocalJWKSet>;

beforeAll(async () => {
  good = await generateKeyPair("RS256");
  attacker = await generateKeyPair("RS256");
  jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(good.publicKey)), kid: "k", alg: "RS256" }] });
});

function sign(
  payload: JWTPayload,
  o: { keys?: Keys; iss?: string; aud?: string; exp?: string } = {},
) {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: "RS256", kid: "k" })
    .setIssuer(o.iss ?? config.teamDomain)
    .setAudience(o.aud ?? config.aud)
    .setExpirationTime(o.exp ?? "5m")
    .sign((o.keys ?? good).privateKey);
}

const me = { email: "Me@Example.com" };

describe("verifyAccessEmail", () => {
  it("returns the lowercased email of a valid token", async () => {
    expect(await verifyAccessEmail(await sign(me), config, jwks)).toBe("me@example.com");
  });

  it("tolerates a trailing slash in the team domain", async () => {
    const c = { ...config, teamDomain: `${config.teamDomain}/` };
    expect(await verifyAccessEmail(await sign(me), c, jwks)).toBe("me@example.com");
  });

  it.each([
    ["signed by someone else", () => sign(me, { keys: attacker })],
    ["for another application", () => sign(me, { aud: "other" })],
    ["from another team", () => sign(me, { iss: "https://evil.cloudflareaccess.com" })],
    ["expired", () => sign(me, { exp: "-1h" })],
    ["a service token without an email", () => sign({ common_name: "svc" })],
    ["garbage", async () => "nope"],
  ])("rejects a token that is %s", async (_name, make) => {
    expect(await verifyAccessEmail(await make(), config, jwks)).toBeNull();
  });

  it("rejects an unsigned token", async () => {
    const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const token = `${enc({ alg: "none" })}.${enc({ ...me, iss: config.teamDomain, aud: config.aud, exp: 9e9 })}.`;
    expect(await verifyAccessEmail(token, config, jwks)).toBeNull();
  });

  it("refuses everyone when there is no token or no configuration", async () => {
    expect(await verifyAccessEmail(null, config, jwks)).toBeNull();
    expect(await verifyAccessEmail(await sign(me), { ...config, aud: "" }, jwks)).toBeNull();
    expect(await verifyAccessEmail(await sign(me), { ...config, teamDomain: "" }, jwks)).toBeNull();
  });
});
