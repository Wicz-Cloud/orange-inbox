import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

export interface AccessConfig {
  // "https://<team>.cloudflareaccess.com"
  teamDomain: string;
  // Audience tag of the Access application in front of this Worker.
  aud: string;
}

// One key set per isolate, so the signing keys aren't fetched on every request.
const keySets = new Map<string, JWTVerifyGetKey>();

function keysFor(teamDomain: string): JWTVerifyGetKey {
  let keys = keySets.get(teamDomain);
  if (!keys) {
    keys = createRemoteJWKSet(new URL("/cdn-cgi/access/certs", teamDomain));
    keySets.set(teamDomain, keys);
  }
  return keys;
}

// The signed-in user's email from a Cloudflare Access token, or null if the
// token is missing, forged, expired, or for another application. Service
// tokens carry no email, so they are nobody here.
export async function verifyAccessEmail(
  token: string | null,
  config: AccessConfig,
  keys?: JWTVerifyGetKey,
): Promise<string | null> {
  const teamDomain = config.teamDomain.trim().replace(/\/+$/, "");
  const aud = config.aud.trim();
  if (!token) return null;
  if (!teamDomain || !aud) {
    // jose skips the audience check when it's unset, so never get that far.
    console.error("ACCESS_TEAM_DOMAIN and ACCESS_AUD must be set; refusing all sign-ins");
    return null;
  }
  try {
    const { payload } = await jwtVerify(token, keys ?? keysFor(teamDomain), {
      issuer: teamDomain,
      audience: aud,
      algorithms: ["RS256"],
      requiredClaims: ["exp"],
    });
    const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
    return email || null;
  } catch (e) {
    console.warn("Access token rejected", e instanceof Error ? e.message : e);
    return null;
  }
}
