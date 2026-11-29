#!/usr/bin/env node
/**
 * Build-time guard on per-brand configuration.
 *
 * The failure modes it exists to prevent:
 *
 *  1. Shipping a client's site with placeholders still in it
 *     ({{RAGIONE_SOCIALE}}, TODO, XXX). Legal text must come from the client;
 *     it is never invented, and it must never reach a customer half-filled.
 *
 *  2. Shipping a client's site with ANOTHER client's legal identity. The
 *     defaults in src/config/brand.ts are Che Pizza's, because this repo is
 *     Che Pizza's deployment — which means a new brand that sets only
 *     VITE_BRAND_NAME would silently publish Che Pizza's company name, VAT
 *     number and privacy contact under its own logo. That is the dangerous
 *     case, and it is the one this check is really for.
 *
 *  3. Shipping a client's site with a "Accedi con Google" button that cannot
 *     work. VITE_GOOGLE_CLIENT_ID is committed and is Che Pizza's OAuth client,
 *     so it reaches every brand's build; Google rejects it from any origin it
 *     has not been told about. The button is therefore off unless
 *     VITE_GOOGLE_LOGIN_ENABLED=true — and this check refuses any other value,
 *     because a typo would silently mean "off".
 *
 *  4. Shipping a client's site still wearing Che Pizza's face or pointing at
 *     Che Pizza's data: the bundled Che Pizza logo (the fallback when
 *     VITE_BRAND_LOGO_URL is empty), Che Pizza's blue (the fallback when
 *     VITE_BRAND_PRIMARY is unset), a chepizzadasalva.it host, or Che Pizza's
 *     brand/business ids — servicesHttp.ts falls back to the Taggi businessId,
 *     so an unset VITE_BUSINESS_ID makes a client's SPA read Che Pizza's
 *     counter.
 *
 *  5. A HALF-IMPORTED brand config reading as "this is Che Pizza's build".
 *     Every check in (2) and (4) hangs off VITE_BRAND_NAME: if it is empty the
 *     build is taken to be Che Pizza's own and nothing is verified. That is
 *     exactly what happened to the sudest Pages project on 2 Sep 2026 — the
 *     Cloudflare bulk env import silently DROPS values containing spaces
 *     (VITE_BRAND_NAME among them) and reads a leading '#' as a comment, so a
 *     build carrying the client's brandId, logo and legal data but no name
 *     went green and published Che Pizza's identity. So: an empty
 *     VITE_BRAND_NAME with any other brand variable set is now an error, not
 *     a Che Pizza build.
 *
 *  6. A client's Pages PREVIEW build carrying no brand variables at all. Each
 *     Pages project builds every branch of this repo as a preview, and the
 *     Preview environment has its own variables, separate from Production: on
 *     returnacy-sudest and returnacy-quieora it was empty, so the build read as
 *     Che Pizza's (nothing set → nothing to check, see 5) and the client's
 *     preview URLs went out with Che Pizza's name, logo, brandId and legal
 *     pages. So on Cloudflare Pages the project decides, not the env: outside
 *     Che Pizza's own project (che-pizza-da-salva) nothing may default to Che
 *     Pizza, and Che Pizza's project may not carry another brand's name.
 *
 * Runs as `prebuild`, so `pnpm build` cannot skip it. Cloudflare Pages passes
 * its project env into the build, so the same check runs there.
 */

const PLACEHOLDER = /\{\{|\}\}|TODO|CHANGEME|XXX|LOREM/i;
const HEX_COLOUR = /^#[0-9a-fA-F]{6}$/;

// Che Pizza's values, duplicated here on purpose: this file has to notice when
// a *different* brand is still carrying them.
const CHE_PIZZA_DEFAULTS = {
  VITE_BRAND_NAME: 'Che Pizza',
  VITE_BRAND_LEGAL_NAME: 'Che Pizza! Di Stella Salvatore',
  VITE_BRAND_LEGAL_ADDRESS: 'via Firenze 25, 35010 Villafranca Padovana (PD)',
  VITE_BRAND_CONTACT_EMAIL: 'salvatore@chepizzadasalva.it',
  VITE_BRAND_LEGAL_TAX_CODE: 'STLSVT02M20G224Y',
  VITE_BRAND_LEGAL_VAT: '05639230282',
  VITE_BRAND_PRIMARY: '#5C8EC7',
};

// Anything of Che Pizza's that can travel inside a *different* variable than
// the one it belongs to: a copied PM URL, a backend host, an id left in place.
// Substring match, case-insensitive, over every VITE_* of a non-Che-Pizza build.
const CHE_PIZZA_MARKERS = [
  ['chepizzadasalva', 'a Che Pizza host/address'],
  ['385d4ebb-4c4b-46e9-8701-0d71bfd7ce47', "Che Pizza's brandId"],
  ['af941888-ec4c-458e-b905-21673241af3e', "Che Pizza's Taggi businessId"],
  ['f103ce67-ad79-4bf6-99ca-1d632caf7786', "Che Pizza's Lissaro businessId"],
];

// Everything a brand other than Che Pizza must state for itself.
const REQUIRED_FOR_NEW_BRAND = [
  'VITE_BRAND_NAME',
  'VITE_BRAND_LEGAL_NAME',
  'VITE_BRAND_LEGAL_ADDRESS',
  'VITE_BRAND_CONTACT_EMAIL',
  'VITE_BRAND_LEGAL_TAX_CODE',
  'VITE_BRAND_LEGAL_VAT',
  // Without these two the client's site wears Che Pizza's logo and Che Pizza's
  // blue: both fall back silently, neither is visible in a diff of the env.
  'VITE_BRAND_LOGO_URL',
  'VITE_BRAND_PRIMARY',
  'VITE_BRAND_ID',
  'VITE_BUSINESS_ID',
  'VITE_USER_SERVICE_URL',
  'VITE_BUSINESS_SERVICE_URL',
  'VITE_PM_URL',
];

const env = process.env;
const errors = [];

// 1. No placeholders anywhere in the brand config.
for (const [key, value] of Object.entries(env)) {
  if (!key.startsWith('VITE_')) continue;
  if (typeof value === 'string' && PLACEHOLDER.test(value)) {
    errors.push(`${key} still contains a placeholder: "${value}"`);
  }
}

// 2. Colours, for any brand: a malformed hex is not a build error in the app —
// applyBrandTheme just ignores it — so the site would come up in Che Pizza's
// blue without a word. Fail here instead.
for (const key of ['VITE_BRAND_PRIMARY', 'VITE_BRAND_PRIMARY_DARK']) {
  const value = (env[key] ?? '').trim();
  if (value !== '' && !HEX_COLOUR.test(value)) {
    errors.push(`${key} must be a #RRGGBB hex colour, got "${value}"`);
  }
}

// 3. Google login is a tri-state switch and typos must not read as "off".
const googleLoginEnabled = (env.VITE_GOOGLE_LOGIN_ENABLED ?? '').trim();
if (googleLoginEnabled !== '' && googleLoginEnabled !== 'true' && googleLoginEnabled !== 'false') {
  errors.push(`VITE_GOOGLE_LOGIN_ENABLED must be "true" or "false" (or unset), got "${googleLoginEnabled}"`);
}

// 3b. The optional customer-handoff card (src/features/handoff/handoff.ts,
// getHandoffLink) needs a valid target key AND a label; the SPA silently shows
// no card otherwise. The label is the half that goes missing: it carries
// spaces, which the Cloudflare bulk import drops (failure mode 5).
const HANDOFF_TARGET = /^[a-z0-9-]{1,40}$/;
const handoffTarget = (env.VITE_HANDOFF_LINK_TARGET ?? '').trim();
const handoffLabel = (env.VITE_HANDOFF_LINK_LABEL ?? '').trim();
const handoffDescription = (env.VITE_HANDOFF_LINK_DESCRIPTION ?? '').trim();
if (handoffTarget !== '' && !HANDOFF_TARGET.test(handoffTarget)) {
  errors.push(`VITE_HANDOFF_LINK_TARGET must match ${HANDOFF_TARGET} (lowercase letters, digits, dashes), got "${handoffTarget}"`);
}
if (handoffTarget !== '' && handoffLabel === '') {
  errors.push('VITE_HANDOFF_LINK_TARGET is set but VITE_HANDOFF_LINK_LABEL is empty: the card would not render');
}
if (handoffTarget === '' && (handoffLabel !== '' || handoffDescription !== '')) {
  errors.push('VITE_HANDOFF_LINK_LABEL/DESCRIPTION are set but VITE_HANDOFF_LINK_TARGET is empty: the card would not render');
}

// 3c. Optional invite links (src/features/referral/referral.ts): on only with
// VITE_REFERRAL_ENABLED=true, a tri-state like Google login, and then the card
// needs its label — the half the bulk import drops (it carries spaces, failure
// mode 5). Card text without the switch means the switch went missing.
const referralEnabled = (env.VITE_REFERRAL_ENABLED ?? '').trim();
const referralLabel = (env.VITE_REFERRAL_LINK_LABEL ?? '').trim();
const referralDescription = (env.VITE_REFERRAL_LINK_DESCRIPTION ?? '').trim();
if (referralEnabled !== '' && referralEnabled !== 'true' && referralEnabled !== 'false') {
  errors.push(`VITE_REFERRAL_ENABLED must be "true" or "false" (or unset), got "${referralEnabled}"`);
}
if (referralEnabled === 'true' && referralLabel === '') {
  errors.push('VITE_REFERRAL_ENABLED is true but VITE_REFERRAL_LINK_LABEL is empty: the invite card would not render');
}
if (referralEnabled === '' && (referralLabel !== '' || referralDescription !== '')) {
  errors.push('VITE_REFERRAL_LINK_LABEL/DESCRIPTION are set but VITE_REFERRAL_ENABLED is unset: invite links would stay off');
}

// 4. An empty VITE_BRAND_NAME means "Che Pizza's own build" — but only if the
// env carries nothing else of a brand. Anything else set is a partial import
// (see failure mode 5), and taking it for Che Pizza would skip every check
// below AND publish Che Pizza's identity under the client's project.
const brandName = (env.VITE_BRAND_NAME ?? '').trim();
// Che Pizza's own Pages project may legitimately carry its own ids/values
// (e.g. VITE_BUSINESS_ID = the Taggi businessId): those are not "another brand".
const isChePizzaOwnValue = (key, value) => {
  const v = value.toLowerCase();
  if (CHE_PIZZA_DEFAULTS[key] && v === CHE_PIZZA_DEFAULTS[key].toLowerCase()) return true;
  return CHE_PIZZA_MARKERS.some(([marker]) => v.includes(marker.toLowerCase()));
};
const partialBrandKeys = Object.keys(env)
  .filter((key) => key !== 'VITE_BRAND_NAME')
  .filter((key) => key.startsWith('VITE_BRAND_') || key === 'VITE_BUSINESS_ID')
  .filter((key) => (env[key] ?? '').trim() !== '')
  .filter((key) => !isChePizzaOwnValue(key, env[key].trim()))
  .sort();

if (brandName === '' && partialBrandKeys.length > 0) {
  errors.push(
    `partial brand configuration: VITE_BRAND_NAME is missing while ${partialBrandKeys.length} ` +
      `brand variable(s) are set (${partialBrandKeys.join(', ')}). ` +
      'Without VITE_BRAND_NAME this build publishes Che Pizza\'s identity. ' +
      'Likely cause: the Cloudflare bulk env import dropped the values containing ' +
      'spaces — re-import from PizzeriaOS/clients/<slug>/pages.env, where every ' +
      'value is double-quoted.',
  );
}

// 5. On Cloudflare Pages, the project is whose build this is (failure mode 6).
// CF_PAGES_URL is <project>.pages.dev or <branch|hash>.<project>.pages.dev.
const CHE_PIZZA_PAGES_PROJECT = 'che-pizza-da-salva';
const onPages = (env.CF_PAGES ?? '').trim() !== '';
let pagesProject = null;
if (onPages) {
  const pagesUrl = (env.CF_PAGES_URL ?? '').trim();
  let host = '';
  try {
    host = new URL(pagesUrl).hostname.toLowerCase();
  } catch {}
  const m = host.match(/^(?:([a-z0-9-]+)\.)?([a-z0-9-]+)\.pages\.dev$/);
  if (!m) {
    errors.push(
      `CF_PAGES is set but CF_PAGES_URL ("${pagesUrl}") is not a *.pages.dev URL: ` +
        'cannot tell which Pages project this build is for, so it is not taken to be Che Pizza\'s.',
    );
  } else {
    pagesProject = m[2];
    const branch = (env.CF_PAGES_BRANCH ?? '').trim() || '(unknown)';
    // A bare <project>.pages.dev is Production; a branch alias is a Preview; an
    // 8-hex prefix is a per-deployment hash, which either environment can get.
    const deployment = !m[1] ? 'Production' : /^[0-9a-f]{8}$/.test(m[1]) ? 'Preview or Production' : 'Preview';
    if (pagesProject !== CHE_PIZZA_PAGES_PROJECT && brandName === '') {
      errors.push(
        `Cloudflare Pages project "${pagesProject}" (branch "${branch}", ${deployment} deployment) is not ` +
          `Che Pizza's (${CHE_PIZZA_PAGES_PROJECT}), but VITE_BRAND_NAME is empty: this build would publish ` +
          "Che Pizza's name, logo, brandId and legal pages. " +
          `Import PizzeriaOS/clients/<slug>/pages.env into this project's ${deployment} environment ` +
          '(Settings → Variables and Secrets) — Preview and Production have separate variables — ' +
          'or turn preview deployments off (Settings → Builds → Branch control → Preview branches: None).',
      );
    }
    if (pagesProject === CHE_PIZZA_PAGES_PROJECT && brandName !== '' && brandName !== CHE_PIZZA_DEFAULTS.VITE_BRAND_NAME) {
      errors.push(
        `Cloudflare Pages project "${pagesProject}" is Che Pizza's, but VITE_BRAND_NAME is "${brandName}": ` +
          "a client's configuration has been set on Che Pizza's project.",
      );
    }
  }
}

// 6. If this is not Che Pizza's build, nothing may fall back to Che Pizza's.
const isChePizza =
  (!onPages || pagesProject === CHE_PIZZA_PAGES_PROJECT) &&
  (brandName === '' || brandName === CHE_PIZZA_DEFAULTS.VITE_BRAND_NAME);
const brandLabel = brandName || `(unnamed, Pages project ${pagesProject ?? 'unknown'})`;

if (!isChePizza) {
  for (const key of REQUIRED_FOR_NEW_BRAND) {
    const value = (env[key] ?? '').trim();
    if (value === '') {
      errors.push(`${key} is required for brand "${brandLabel}" (would fall back to Che Pizza's value)`);
      continue;
    }
    const inherited = CHE_PIZZA_DEFAULTS[key];
    if (inherited && value.toLowerCase() === inherited.toLowerCase()) {
      errors.push(`${key} is still Che Pizza's value ("${value}") while building brand "${brandLabel}"`);
    }
  }

  for (const [key, value] of Object.entries(env)) {
    if (!key.startsWith('VITE_') || typeof value !== 'string') continue;
    const haystack = value.toLowerCase();
    for (const [marker, what] of CHE_PIZZA_MARKERS) {
      if (haystack.includes(marker)) {
        errors.push(`${key} still carries ${what} ("${value}") while building brand "${brandLabel}"`);
      }
    }
  }
}

if (errors.length > 0) {
  console.error('\n✖ Brand configuration check failed:\n');
  for (const e of errors) console.error(`   - ${e}`);
  console.error('\n  See PROVISION-BRAND.md → "SPA per brand".');
  console.error('  Legal text (company name, address, VAT, contact) must be supplied by the client.\n');
  process.exit(1);
}

// Mirrors isGoogleLoginEnabled() in src/lib/brand-flags.ts: Che Pizza's own
// build keeps the button, everyone else has to ask for it.
const googleLoginOn = googleLoginEnabled === 'true' || isChePizza;
console.log(`✔ Brand configuration OK (${isChePizza ? 'Che Pizza (defaults)' : brandName})`);
console.log(`  Google login: ${googleLoginOn ? 'on' : 'off (button hidden)'}`);
console.log(`  Handoff card: ${handoffTarget ? `on (${handoffTarget})` : 'off'}`);
console.log(`  Invite links: ${referralEnabled === 'true' ? 'on' : 'off'}`);
