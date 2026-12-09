// Which website belongs to which buyer, and how to pick the best icon from a website's home page.
// Pure functions (no network), covered by test/buyerLogos.test.js. The route in routes/logos.js does the fetching,
// and only ever contacts the websites listed here, so it can't be pointed at anything else.
// Order matters: the first match wins, so specific buyers come before general ones. A wrong or dead address only means
// that buyer keeps its initials badge.
export const BUYER_SITES = [
  ['national treasury', 'treasury.gov.za'], ['sars|revenue service', 'sars.gov.za'], ['sassa|social security agency', 'sassa.gov.za'],
  ['sanral|national roads agency', 'sanral.co.za'], ['eskom', 'eskom.co.za'], ['transnet', 'transnet.net'], ['prasa|passenger rail agency', 'prasa.com'],
  ['airports company', 'airports.co.za'], ['sabc|broadcasting corporation', 'sabc.co.za'], ['sita|state information technology', 'sita.co.za'],
  ['nsfas|student financial aid', 'nsfas.org.za'], ['csir', 'csir.co.za'], ['rand water', 'randwater.co.za'], ['umgeni', 'umgeni.co.za'],
  ['unisa', 'unisa.ac.za'], ['armscor', 'armscor.co.za'], ['road accident fund', 'raf.co.za'], ['land bank', 'landbank.co.za'], ['sanparks', 'sanparks.org'],
  ['city of johannesburg|joburg', 'joburg.org.za'], ['tshwane', 'tshwane.gov.za'], ['ekurhuleni', 'ekurhuleni.gov.za'], ['city of cape town', 'capetown.gov.za'],
  ['ethekwini', 'durban.gov.za'], ['mangaung', 'mangaung.co.za'], ['nelson mandela bay', 'nelsonmandelabay.gov.za'], ['buffalo city', 'buffalocity.gov.za'],
  ['gauteng', 'gauteng.gov.za'], ['western cape', 'westerncape.gov.za'], ['kwazulu', 'kzntopbusiness.co.za'], ['eastern cape', 'ecprov.gov.za'],
  ['limpopo', 'limpopo.gov.za'], ['mpumalanga', 'mpumalanga.gov.za'], ['north west', 'nwpg.gov.za'], ['free state', 'fs.gov.za'], ['northern cape', 'ncpg.gov.za'],
  ['health', 'health.gov.za'], ['basic education', 'education.gov.za'], ['higher education', 'dhet.gov.za'], ['public works', 'publicworks.gov.za'],
  ['water and sanitation', 'dws.gov.za'], ['transport', 'transport.gov.za'], ['police', 'saps.gov.za'], ['home affairs', 'dha.gov.za'],
  ['defence', 'dod.mil.za'], ['justice', 'justice.gov.za'], ['correctional', 'dcs.gov.za'], ['human settlements', 'dhs.gov.za'],
  ['social development', 'dsd.gov.za'], ['employment and labour', 'labour.gov.za'], ['sport', 'dsac.gov.za'], ['tourism', 'tourism.gov.za'],
  ['agriculture', 'agriculture.gov.za'], ['mineral resources|petroleum', 'dmpr.gov.za'], ['electricity|energy', 'energy.gov.za'], ['trade, industry|trade industry', 'thedtic.gov.za'], ['communications', 'dcdt.gov.za'],
];

/** Website for a buyer name, or '' when we don't know it. */
export function siteFor(buyer) {
  const b = String(buyer || '').toLowerCase();
  if (!b) return '';
  for (const [pat, host] of BUYER_SITES) if (new RegExp('\\b(?:' + pat + ')', 'i').test(b)) return host;
  return '';
}

/** From a home page's HTML, the icon addresses worth trying, best first (bigger touch icons before tiny favicons). */
export function iconCandidates(html, base) {
  const out = [];
  for (const m of String(html || '').matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0], rel = (/rel\s*=\s*["']([^"']+)["']/i.exec(tag) || [])[1] || '', href = (/href\s*=\s*["']([^"']+)["']/i.exec(tag) || [])[1];
    if (!href || !/icon/i.test(rel) || /mask-icon/i.test(rel)) continue;
    const size = parseInt(((/sizes\s*=\s*["'](\d+)/i.exec(tag)) || [])[1] || '0', 10);
    let url; try { url = new URL(href, base).toString(); } catch (_) { continue; }
    out.push({ url, score: (/apple-touch/i.test(rel) ? 1000 : 0) + size });
  }
  out.sort((a, b) => b.score - a.score);
  const urls = out.map((x) => x.url); urls.push(new URL('/favicon.ico', base).toString());
  return [...new Set(urls)].filter((u) => !/\.svg(\?|$)/i.test(u)); // SVG is skipped on purpose (it can carry scripts)
}

export const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/x-icon', 'image/vnd.microsoft.icon']);

/** What to search for on Wikipedia for each site's logo (the lead picture of an organisation's article is normally its logo). */
export const WIKI_NAMES = {
  'treasury.gov.za': 'National Treasury South Africa', 'sars.gov.za': 'South African Revenue Service', 'sassa.gov.za': 'South African Social Security Agency',
  'sanral.co.za': 'South African National Roads Agency', 'eskom.co.za': 'Eskom', 'transnet.net': 'Transnet', 'prasa.com': 'Passenger Rail Agency of South Africa',
  'airports.co.za': 'Airports Company South Africa', 'sabc.co.za': 'South African Broadcasting Corporation', 'sita.co.za': 'State Information Technology Agency',
  'nsfas.org.za': 'National Student Financial Aid Scheme', 'csir.co.za': 'Council for Scientific and Industrial Research', 'randwater.co.za': 'Rand Water',
  'umgeni.co.za': 'Umgeni-uThukela Water', 'unisa.ac.za': 'University of South Africa', 'armscor.co.za': 'Armscor', 'raf.co.za': 'Road Accident Fund South Africa',
  'landbank.co.za': 'Land and Agricultural Development Bank of South Africa', 'sanparks.org': 'South African National Parks', 'joburg.org.za': 'City of Johannesburg Metropolitan Municipality',
  'tshwane.gov.za': 'City of Tshwane Metropolitan Municipality', 'ekurhuleni.gov.za': 'Ekurhuleni Metropolitan Municipality', 'capetown.gov.za': 'City of Cape Town',
  'durban.gov.za': 'eThekwini Metropolitan Municipality', 'mangaung.co.za': 'Mangaung Metropolitan Municipality', 'nelsonmandelabay.gov.za': 'Nelson Mandela Bay Metropolitan Municipality',
  'buffalocity.gov.za': 'Buffalo City Metropolitan Municipality', 'health.gov.za': 'National Department of Health South Africa', 'education.gov.za': 'Department of Basic Education South Africa',
  'dhet.gov.za': 'Department of Higher Education and Training South Africa', 'publicworks.gov.za': 'Department of Public Works and Infrastructure South Africa',
  'dws.gov.za': 'Department of Water and Sanitation South Africa', 'transport.gov.za': 'Department of Transport South Africa', 'saps.gov.za': 'South African Police Service',
  'dha.gov.za': 'Department of Home Affairs South Africa', 'dod.mil.za': 'South African National Defence Force', 'justice.gov.za': 'Department of Justice and Constitutional Development South Africa',
  'dcs.gov.za': 'Department of Correctional Services South Africa', 'dhs.gov.za': 'Department of Human Settlements South Africa', 'dsd.gov.za': 'Department of Social Development South Africa',
  'labour.gov.za': 'Department of Employment and Labour South Africa', 'dsac.gov.za': 'Department of Sport, Arts and Culture South Africa', 'tourism.gov.za': 'Department of Tourism South Africa',
  'agriculture.gov.za': 'Department of Agriculture South Africa', 'dmpr.gov.za': 'Department of Mineral and Petroleum Resources South Africa', 'energy.gov.za': 'Department of Electricity and Energy South Africa',
  'thedtic.gov.za': 'Department of Trade, Industry and Competition South Africa', 'dcdt.gov.za': 'Department of Communications and Digital Technologies South Africa',
  'gauteng.gov.za': 'Gauteng Provincial Government', 'westerncape.gov.za': 'Western Cape Government', 'kzntopbusiness.co.za': 'KwaZulu-Natal Provincial Government',
  'ecprov.gov.za': 'Eastern Cape Provincial Government', 'limpopo.gov.za': 'Limpopo Provincial Government', 'mpumalanga.gov.za': 'Mpumalanga Provincial Government',
  'nwpg.gov.za': 'North West Provincial Government', 'fs.gov.za': 'Free State Provincial Government', 'ncpg.gov.za': 'Northern Cape Provincial Government',
};
/** Address of the MediaWiki search that returns the best match's lead picture. */
export function wikiUrl(host) {
  const q = WIKI_NAMES[host]; if (!q) return '';
  return 'https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrlimit=4&prop=pageimages&piprop=thumbnail&pithumbsize=256&format=json&origin=*&gsrsearch=' + encodeURIComponent(q);
}
/** Thumbnail address out of that reply, or ''. */
export function wikiThumb(json, mustMatch = '') {
  const pages = Object.values((json && json.query && json.query.pages) || {}).sort((a, b) => (a.index || 9) - (b.index || 9));
  const words = distinctive(mustMatch);
  for (const p of pages) if (p && (!words.length || words.some((w) => String(p.title || '').toLowerCase().includes(w))) && p.thumbnail && /^https:\/\/upload\.wikimedia\.org\//.test(p.thumbnail.source || '')) return p.thumbnail.source;
  return '';
}

const STOPW = new Set(['the', 'of', 'and', 'for', 'department', 'dept', 'national', 'south', 'african', 'africa', 'republic', 'municipality', 'local', 'city', 'metropolitan', 'district', 'provincial', 'government', 'limited', 'ltd', 'soc', 'pty', 'sa', 'province', 'office', 'agency', 'board', 'council']);
/** Words of a buyer's name that identify it ("Msukaligwa", "Walter Sisulu"), used to check a Wikipedia page is about the same body. */
export function distinctive(name) { return String(name || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 3 && !STOPW.has(w)); }
/** Search address for a buyer we have no website for: look it up by its own name. */
export function wikiNameUrl(name) {
  return 'https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrlimit=4&prop=pageimages&piprop=thumbnail&pithumbsize=256&format=json&origin=*&gsrsearch=' + encodeURIComponent(String(name).slice(0, 120) + ' South Africa');
}
export const nameKey = (name) => 'name:' + String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 100);

/** Likely website addresses for a buyer we have no list entry for. South African municipalities and agencies mostly use
 *  their own name: "Msunduzi Local Municipality" -> msunduzi.gov.za. Several guesses, checked against the page afterwards. */
export function guessHosts(name) {
  const w = distinctive(name).slice(0, 3); if (!w.length) return [];
  const one = w[0], out = [];
  const bare = String(name).toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((x) => x && !/^(the|of|local|district|metropolitan|municipality|muni|soc|ltd|pty|limited)$/.test(x)).slice(0, 3).join('');
  const all = bare.length > one.length && bare.length <= 24 ? bare : w.join('');
  const ext = /municipal|council|city of|district|metro|local/i.test(name) ? ['gov.za', 'org.za', 'co.za'] : ['gov.za', 'co.za', 'org.za'];
  for (const e of ext) { out.push(one + '.' + e); if (all !== one) out.push(all + '.' + e); }
  return [...new Set(out)].slice(0, 5);
}

/** Some departments' addresses open a webmail sign-in (Outlook Web App) instead of a home page, and its icon is Microsoft's, not theirs.
 *  True when a page looks like that, so its icon is never used. */
export function looksLikeMailLogin(html) {
  const h = String(html || '').slice(0, 60000).toLowerCase();
  const title = (/<title[^>]*>([^<]*)/i.exec(h) || [])[1] || '';
  return /outlook|owa\b|webmail|sign in to your account|microsoft/.test(title) || /\/owa\/|owaauth|outlook\.office|outlook\.live|aadcdn\.msauth|logincdn\.msauth/.test(h);
}
/** An icon address that is clearly Microsoft's mail icon. */
export function isMailIconUrl(u) { return /outlook|\/owa\/|office365|office\.com|microsoft|msauth|live\.com/i.test(String(u || '')); }
/** Buyers whose own website or the icon services were seen returning the wrong logo: only Wikipedia / a hand-saved file is used for them. */
export const OWN_SITE_UNRELIABLE = new Set(['dcs.gov.za']);
/** Copies saved before this date for those hosts are ignored (they may hold the wrong icon) and fetched again. */
export const LOGO_FIX_DATE = '2026-12-09T00:00:00Z';
