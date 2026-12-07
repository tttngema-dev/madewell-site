// Which website belongs to which buyer, and how to pick the best icon from a website's home page.
// Pure functions (no network), covered by test/buyerLogos.test.js. The route in routes/logos.js does the fetching,
// and only ever contacts the websites listed here, so it can't be pointed at anything else.
// Order matters: the first match wins, so specific buyers come before general ones. A wrong or dead address only means
// that buyer keeps its initials badge.
export const BUYER_SITES = [
  ['national treasury', 'treasury.gov.za'], ['sars|revenue service', 'sars.gov.za'], ['sassa|social security agency', 'sassa.gov.za'],
  ['sanral|national roads agency', 'sanral.co.za'], ['eskom', 'eskom.co.za'], ['transnet', 'transnet.net'], ['prasa|passenger rail agency', 'prasa.com'],
  ['airports company', 'airports.co.za'], ['sabc|broadcasting corporation', 'sabc.co.za'], ['sita|state information technology', 'sita.co.za'],
  ['nsfas|student financial aid', 'nsfas.org.za'], ['csir', 'csir.co.za'], ['rand water', 'randwater.co.za'], ['umgeni', 'umgeni-uthukela.co.za'],
  ['unisa', 'unisa.ac.za'], ['armscor', 'armscor.co.za'], ['road accident fund', 'raf.co.za'], ['land bank', 'landbank.co.za'], ['sanparks', 'sanparks.org'],
  ['city of johannesburg|joburg', 'joburg.org.za'], ['tshwane', 'tshwane.gov.za'], ['ekurhuleni', 'ekurhuleni.gov.za'], ['city of cape town', 'capetown.gov.za'],
  ['ethekwini', 'durban.gov.za'], ['mangaung', 'mangaung.co.za'], ['nelson mandela bay', 'nelsonmandelabay.gov.za'], ['buffalo city', 'buffalocity.gov.za'],
  ['gauteng', 'gauteng.gov.za'], ['western cape', 'westerncape.gov.za'], ['kwazulu', 'kzntopbusiness.co.za'], ['eastern cape', 'ecprov.gov.za'],
  ['limpopo', 'limpopo.gov.za'], ['mpumalanga', 'mpumalanga.gov.za'], ['north west', 'nwpg.gov.za'], ['free state', 'fs.gov.za'], ['northern cape', 'ncpg.gov.za'],
  ['health', 'health.gov.za'], ['basic education', 'education.gov.za'], ['higher education', 'dhet.gov.za'], ['public works', 'dpw.gov.za'],
  ['water and sanitation', 'dws.gov.za'], ['transport', 'transport.gov.za'], ['police', 'saps.gov.za'], ['home affairs', 'dha.gov.za'],
  ['defence', 'dod.mil.za'], ['justice', 'justice.gov.za'], ['correctional', 'dcs.gov.za'], ['human settlements', 'dhs.gov.za'],
  ['social development', 'dsd.gov.za'], ['employment and labour', 'labour.gov.za'], ['sport', 'dsac.gov.za'], ['tourism', 'tourism.gov.za'],
  ['agriculture', 'dalrrd.gov.za'], ['mineral resources', 'dmre.gov.za'], ['trade, industry|trade industry', 'thedtic.gov.za'], ['communications', 'dcdt.gov.za'],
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
