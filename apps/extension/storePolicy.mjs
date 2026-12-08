/**
 * The store listing's promises against the manifest (audit EX-2): every permission the manifest asks
 * for has a justification in STORE.md and is named in the privacy policy, every site a content script
 * runs on is listed in STORE.md and named in the policy (one build since 0.10.0, user ask 2026-12-08),
 * and the extension asks for no other host access, which both say it doesn't. build.mjs refuses a store package that breaks one, and
 * store.test.mjs runs the same check in CI.
 */

/** How the privacy policy names each permission it explains. A new permission needs a line here. */
export const POLICY_NAMES = {
  storage: "storage",
  sidePanel: "the side panel",
  notifications: "notifications",
  alarms: "alarms",
};

/** How the privacy policy names each site the content script runs on, by host. */
export const SITE_NAMES = {
  "axiom.trade": "Axiom",
  "padre.gg": "Terminal",
  "gmgn.ai": "GMGN",
};

/** The site a content script's match pattern names, by its registrable host. */
function siteOf(pattern) {
  const host = /^https:\/\/(?:\*\.)?([^/]+)\//.exec(pattern)?.[1] ?? "";
  return Object.keys(SITE_NAMES).find((h) => host === h || host.endsWith(`.${h}`)) ?? null;
}

/** What STORE.md or the privacy policy leaves unjustified in `manifest`; empty when they agree. */
export function storePolicyGaps(manifest, storeMd, privacyHtml) {
  const gaps = [];
  const policy = privacyHtml.replace(/\s+/g, " ");
  for (const permission of manifest.permissions ?? []) {
    if (!storeMd.includes(`- \`${permission}\`:`))
      gaps.push(`STORE.md has no justification for ${permission}`);
    const named = POLICY_NAMES[permission];
    if (!named || !policy.includes(named)) gaps.push(`the privacy policy doesn't name ${permission}`);
  }
  for (const script of manifest.content_scripts ?? []) {
    for (const pattern of script.matches ?? []) {
      if (!storeMd.includes(`\`${pattern}\``))
        gaps.push(`STORE.md doesn't list the content script's site ${pattern}`);
      const site = siteOf(pattern);
      if (!site || !policy.includes(SITE_NAMES[site]))
        gaps.push(`the privacy policy doesn't name the content script's site ${pattern}`);
    }
  }
  for (const key of ["host_permissions", "optional_host_permissions", "optional_permissions"]) {
    if ((manifest[key] ?? []).length) gaps.push(`${key} is set, but STORE.md and the policy promise none`);
  }
  return gaps;
}
