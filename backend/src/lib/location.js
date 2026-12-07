// Where a tender is from. Province comes from the tender's own data first; when that is empty we look for place names,
// and tenders from national bodies (national departments, SANRAL, Eskom...) are labelled "National" instead of left blank.
// Pure functions, no dependencies, covered by test/location.test.js.

const PLACES = [
  ['Gauteng', /\b(jhb|johannesburg|joburg|tshwane|pretoria|ekurhuleni|sedibeng|soweto|midrand|centurion|sandton|benoni|boksburg|brakpan|springs|germiston|kempton park|edenvale|alberton|roodepoort|randburg|krugersdorp|vereeniging|vanderbijlpark|westonaria|randfontein|carletonville|mogale|merafong|lesedi|emfuleni|midvaal|rand west|city of tshwane|oliver tambo|o\.?r\.? tambo|lanseria|waterkloof|rosslyn|bronkhorstspruit)\b/i],
  ['Western Cape', /\b(cape town|stellenbosch|paarl|george|worcester|mossel bay|knysna|overberg|cape winelands|swartland|saldanha|malmesbury|hermanus|oudtshoorn|beaufort west|vredendal|bellville|mitchells plain|khayelitsha|atlantis|langebaan|breede valley|drakenstein|witzenberg|cederberg|west coast district|garden route|central karoo|bitou|plettenberg|swellendam|theewaterskloof|robertson|montagu)\b/i],
  ['KwaZulu-Natal', /\b(ethekwini|durban|pietermaritzburg|msunduzi|richards bay|newcastle|ladysmith|umhlanga|uthukela|umgungundlovu|empangeni|uthungulu|king cetshwayo|ilembe|harry gwala|zululand|ugu|umkhanyakude|umzinyathi|amajuba|vryheid|ulundi|pinetown|port shepstone|kokstad|estcourt|mtubatuba|stanger|kwadukuza|ballito|scottburgh|hluhluwe|jozini|nongoma|dundee|greytown|mandeni|umlazi|phoenix durban|bluff)\b/i],
  ['Eastern Cape', /\b(buffalo city|nelson mandela bay|gqeberha|port elizabeth|east london|mthatha|makhanda|grahamstown|queenstown|komani|king william'?s town|qonce|bhisho|alfred nzo|amathole|chris hani|oliver reginald tambo|or tambo district|joe gqabi|sarah baartman|kouga|jeffreys bay|uitenhage|kariega|despatch|graaff-?reinet|cradock|butterworth|idutywa|lusikisiki|flagstaff|ngqeleni|port st johns|aliwal north|burgersdorp|humansdorp|fort beaufort|mount frere|maclear|elliot|cofimvaba)\b/i],
  ['Free State', /\b(mangaung|bloemfontein|welkom|bethlehem|sasolburg|kroonstad|parys|virginia|odendaalsrus|botshabelo|thaba nchu|harrismith|phuthaditjhaba|qwaqwa|ficksburg|senekal|heilbron|frankfort|trompsburg|xhariep|thabo mofutsanyana|lejweleputswa|fezile dabi|matjhabeng|maluti-?a-?phofung|moqhaka|nala|setsoto|dihlabeng|metsimaholo|ngwathe|kopanong)\b/i],
  ['Limpopo', /\b(polokwane|thohoyandou|giyani|tzaneen|mokopane|musina|vhembe|capricorn district|waterberg|sekhukhune|mopani|bela[- ]bela|modimolle|lephalale|thabazimbi|phalaborwa|louis trichardt|makhado|burgersfort|groblersdal|marble hall|jane furse|seshego|lebowakgomo|ba-?phalaborwa|greater tzaneen|greater giyani|collins chabane|thulamela|molemole|blouberg|lepelle-?nkumpi|elias motsoaledi|fetakgomo|tubatse|mogalakwena|ephraim mogale)\b/i],
  ['Mpumalanga', /\b(mbombela|nelspruit|emalahleni|witbank|secunda|ehlanzeni|nkangala|gert sibande|middelburg mpumalanga|ermelo|standerton|barberton|white river|hazyview|kanyamazane|mkhondo|piet retief|volksrust|lydenburg|mashishing|sabie|graskop|malelane|komatipoort|kriel|bethal|embalenhle|kwamhlanga|siyabuswa|steve tshwete|victor khanye|govan mbeki|msukaligwa|dr js moroka|thembisile hani|bushbuckridge|chief albert luthuli|dipaleseng|lekwa|pixley ka seme|mkhondo)\b/i],
  ['Northern Cape', /\b(kimberley|upington|sol plaatje|kuruman|springbok|de aar|calvinia|colesberg|postmasburg|kathu|sutherland|carnarvon|pofadder|jan kempdorp|warrenton|hartswater|douglas|keimoes|kakamas|namakwa|pixley ka seme district|john taolo gaetsewe|frances baard|zf mgcawu|z\.?f\.? mgcawu|dawid kruiper|gamagara|ga-?segonyana|tsantsabane|kgatelopele|siyathemba|siyancuma|emthanjeni|renosterberg|thembelihle|ubuntu)\b/i],
  ['North West', /\b(mahikeng|mafikeng|rustenburg|klerksdorp|potchefstroom|brits|bojanala|madibeng|matlosana|jb marks|moses kotane|moretele|kagisano|molopo|ratlou|ngaka modiri molema|dr ruth segomotsi mompati|dr kenneth kaunda|taung|vryburg|lichtenburg|zeerust|ventersdorp|stilfontein|orkney|hartbeespoort|mogwase|sun city|pilanesberg|tlokwe|maquassi hills|naledi|greater taung|mamusa|kgetlengrivier|ramotshere|ditsobotla|tswaing)\b/i],
];

const PROVINCES = [
  ['Eastern Cape', /\beastern\s+cape\b|\bec\s+(?:province|department|dept)\b/i],
  ['Western Cape', /\bwestern\s+cape\b|\bwc\s+(?:province|department|dept)\b/i],
  ['Northern Cape', /\bnorthern\s+cape\b/i],
  ['North West', /\bnorth[\s-]+west\b/i],
  ['Free State', /\bfree\s+state\b/i],
  ['Gauteng', /\bgauteng\b|\bgdoh\b|\bgdard\b|\bgdid\b|\bgdhs\b/i],
  ['KwaZulu-Natal', /\bkwa[\s-]?zulu[\s-]*natal\b|\bkzn\b|\bkzn[a-z]{2,4}\b/i],
  ['Limpopo', /\blimpopo\b/i],
  ['Mpumalanga', /\bmpumalanga\b/i],
];

const NATIONAL_NAMES = /^(?:national department of |department of |dept\.? of |the )?(tourism|health|basic education|higher education(?: and training)?|public works(?: and infrastructure)?|water and sanitation|defence(?: and military veterans)?|police|home affairs|agriculture(?:, land reform and rural development)?|transport|justice(?: and constitutional development)?|national treasury|treasury|trade,? industry(?: and competition)?|sport,? arts(?: and culture)?|social development|human settlements|employment and labour|correctional services|forestry,? fisheries(?: and the environment)?|environment(?:al affairs)?|mineral resources(?: and energy)?|electricity(?: and energy)?|communications(?: and digital technologies)?|cooperative governance(?: and traditional affairs)?|women,? youth(?: and persons with disabilities)?|planning,? monitoring(?: and evaluation)?|small business development|science(?: and innovation)?|international relations(?: and cooperation)?|public service(?: and administration)?|statistics south africa|presidency|the presidency|parliament)$/i;
const NATIONAL_BODIES = /\b(?:national|south african|south africa|republic of south africa|sanral|sanparks|sars|sassa|sabc|sita|saps|sanral|nsfas|nrf|csir|ncc|nlc|cipc|psira|armscor|denel|transnet|eskom|prasa|acsa|airports company|air traffic|land bank|post office|telkom|petro ?sa|mintek|water research|rand water|umgeni|unisa|council for|competition commission|auditor[- ]general|public protector|statistics south africa|road accident fund|passenger rail|national treasury|national department)\b/i;

/** Province named in a piece of text: "Free State", "KZN", or a town / municipality we know. '' when nothing matches. */
export function provinceFromText(text) {
  const s = String(text || '');
  if (!s) return '';
  for (const [name, re] of PROVINCES) if (re.test(s)) return name;
  for (const [name, re] of PLACES) if (re.test(s)) return name;
  return '';
}

/** true when the buyer is a national body (so the tender is "National", not missing a province). */
export function isNationalBuyer(buyer) {
  const b = String(buyer || '').trim();
  if (!b || provinceFromText(b)) return false;
  return NATIONAL_NAMES.test(b) || NATIONAL_BODIES.test(b);
}

/** What to show: the province, or "National" for national buyers, or '' when we honestly do not know. */
export function regionFor(province, buyer) {
  return province || (isNationalBuyer(buyer) ? 'National' : '');
}
