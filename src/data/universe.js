// Decides which AMFI schemes belong in the Market dashboard and how each is grouped:
// asset class, cleaned sub-category, target-mix bucket and (heuristic) tax class.
// Universe = open-ended, Direct plan, Growth option, in Equity / Hybrid / Index / FoF.

const DEBT_WORDS =
  /\b(sdl|gilt|g-?secs?|gsec|bonds?|crisil[- ]?ibx|ibx|bharat bond|target maturity|t-?bills?|liquid|money market|overnight|debt|corporate|psu bond|banking (and|&) psu|income|treasury|1d rate|constant maturity|duration|floater|floating|credit risk|fixed term|savings fund|short term|medium term|long term|ultra short|accrual|dynamic bond)\b/i;
const INTL_WORDS =
  /(nasdaq|s&p ?500|\bus\b|u\.s\.|\busa\b|american|global|world|international|overseas|hang ?seng|taiwan|japan|china|europe|emerging|msci|greater china|asia|fang|developed|brazil|korea)/i;
const GOLD_WORDS = /(gold|silver|precious)/i;
const SECTOR_INDEX_WORDS =
  /(bank|financial|\bit\b|tech|pharma|health|psu|infra|auto|fmcg|consum|energy|defen|realty|manufactur|\bev\b|digital|capital market|commodit|metal|media|services|housing|tourism|rail|mobility|innovation|esg|mnc|shariah|transport|logistic|oil|power|chemical|cpse|insurance|india consumption|new age|internet|semiconductor|telecom)/i;
const FACTOR_WORDS = /(momentum|alpha|quality|low vol|value|equal weight|dividend|growth sectors|multi factor|quant)/i;
const BROAD_WORDS = /(nifty ?500|total market|multicap|multi cap|largemidcap|large ?midcap|large & mid|midsmall|mid ?small|nifty 200|bse 500|flexi)/i;

export const BUCKETS = {
  large_index: 'Large cap & index',
  flexi_multi: 'Flexi / multi / value',
  mid: 'Mid cap',
  small: 'Small cap',
  hybrid: 'Hybrid',
  thematic_intl: 'Sectoral, thematic & international',
  gold_silver: 'Gold & silver',
};

function eqSub(sub, name) {
  const s = sub.toLowerCase();
  if (s.includes('large & mid')) return ['Large & Mid Cap', 'flexi_multi'];
  if (s.includes('large cap')) return ['Large Cap', 'large_index'];
  if (s.includes('mid cap')) return ['Mid Cap', 'mid'];
  if (s.includes('small cap')) return ['Small Cap', 'small'];
  if (s.includes('flexi')) return ['Flexi Cap', 'flexi_multi'];
  if (s.includes('multi cap')) return ['Multi Cap', 'flexi_multi'];
  if (s.includes('focused')) return ['Focused', 'flexi_multi'];
  if (s.includes('value')) return ['Value', 'flexi_multi'];
  if (s.includes('contra')) return ['Contra', 'flexi_multi'];
  if (s.includes('dividend')) return ['Dividend Yield', 'flexi_multi'];
  if (s.includes('elss') || s.includes('tax saver')) return ['ELSS', 'flexi_multi'];
  if (s.includes('sectoral') || s.includes('thematic')) return [INTL_WORDS.test(name) ? 'International Equity' : 'Sectoral/Thematic', 'thematic_intl'];
  return ['Other Equity', 'flexi_multi'];
}

/**
 * @param {string} category  text inside "Open Ended Schemes( ... )"
 * @param {string} name      scheme name
 * @returns {null | {assetClass, subcat, bucket, taxClass, flags}}
 */
export function classify(category, name) {
  if (!category) return null;
  const cat = category.replace(/\s+/g, ' ').trim();
  if (/segregated/i.test(name)) return null;
  // Exchange-traded funds trade on the stock exchange, not through Coin's MF flow (ETF FoFs are fine)
  if (/exchange traded|\betf\b/i.test(name) && !/fof|fund of funds?/i.test(name)) return null;
  const dash = cat.indexOf(' - ');
  const group = (dash >= 0 ? cat.slice(0, dash) : cat).trim();
  const sub = (dash >= 0 ? cat.slice(dash + 3) : '').trim();
  const flags = { elss: false, sectoral: false, intl: false, gold: false, small: false, index: false, fof: false };

  if (/^equity scheme/i.test(group)) {
    const [subcat, bucket] = eqSub(sub, name);
    flags.elss = subcat === 'ELSS';
    flags.sectoral = subcat === 'Sectoral/Thematic';
    flags.intl = subcat === 'International Equity';
    flags.small = subcat === 'Small Cap';
    // Feeder-style "equity" schemes that invest abroad are not equity-taxed in India
    return { assetClass: 'equity', subcat, bucket, taxClass: flags.intl ? 'other' : 'equity', flags };
  }

  if (/^hybrid scheme/i.test(group)) {
    const s = sub.toLowerCase();
    let subcat = 'Hybrid';
    let taxClass = 'other';
    if (s.includes('aggressive')) [subcat, taxClass] = ['Aggressive Hybrid', 'equity'];
    else if (s.includes('balanced advantage') || s.includes('dynamic asset')) [subcat, taxClass] = ['Balanced Advantage', 'equity'];
    else if (s.includes('equity savings')) [subcat, taxClass] = ['Equity Savings', 'equity'];
    else if (s.includes('arbitrage')) [subcat, taxClass] = ['Arbitrage', 'equity'];
    else if (s.includes('multi asset')) [subcat, taxClass] = ['Multi Asset', 'other'];
    else if (s.includes('balanced hybrid')) [subcat, taxClass] = ['Balanced Hybrid', 'other'];
    else if (s.includes('conservative')) [subcat, taxClass] = ['Conservative Hybrid', 'debt'];
    return { assetClass: 'hybrid', subcat, bucket: 'hybrid', taxClass, flags };
  }

  const isIndexGroup = /^index funds/i.test(group) || (/^other scheme/i.test(group) && /index funds/i.test(sub));
  if (isIndexGroup) {
    if (/debt/i.test(sub) || DEBT_WORDS.test(name)) return null;
    flags.index = true;
    if (/hybrid/i.test(sub)) return { assetClass: 'index', subcat: 'Hybrid Index', bucket: 'hybrid', taxClass: 'other', flags };
    if (GOLD_WORDS.test(name)) {
      flags.gold = true;
      return { assetClass: 'index', subcat: 'Gold/Silver Index', bucket: 'gold_silver', taxClass: 'other', flags };
    }
    if (INTL_WORDS.test(name)) {
      flags.intl = true;
      return { assetClass: 'index', subcat: 'International Index', bucket: 'thematic_intl', taxClass: 'other', flags };
    }
    if (/small ?cap|microcap|micro ?cap/i.test(name)) {
      flags.small = true;
      return { assetClass: 'index', subcat: 'Small Cap Index', bucket: 'small', taxClass: 'equity', flags };
    }
    if (/mid ?cap/i.test(name) && !/large ?mid|midsmall|mid ?small/i.test(name))
      return { assetClass: 'index', subcat: 'Mid Cap Index', bucket: 'mid', taxClass: 'equity', flags };
    if (FACTOR_WORDS.test(name)) return { assetClass: 'index', subcat: 'Factor Index', bucket: 'flexi_multi', taxClass: 'equity', flags };
    if (BROAD_WORDS.test(name)) return { assetClass: 'index', subcat: 'Broad Market Index', bucket: 'flexi_multi', taxClass: 'equity', flags };
    if (SECTOR_INDEX_WORDS.test(name)) {
      flags.sectoral = true;
      return { assetClass: 'index', subcat: 'Sectoral Index', bucket: 'thematic_intl', taxClass: 'equity', flags };
    }
    return { assetClass: 'index', subcat: 'Large Cap Index', bucket: 'large_index', taxClass: 'equity', flags };
  }

  const isOverseasFoF = /overseas/i.test(group) || /fof overseas|investing overseas/i.test(sub);
  const isDomesticFoF = /fund of funds scheme \(domestic\)/i.test(group) || /fof domestic/i.test(sub);
  if (isOverseasFoF || isDomesticFoF) {
    if (DEBT_WORDS.test(name)) return null;
    flags.fof = true;
    if (isOverseasFoF || INTL_WORDS.test(name)) {
      flags.intl = true;
      return { assetClass: 'fof', subcat: 'International FoF', bucket: 'thematic_intl', taxClass: 'other', flags };
    }
    if (GOLD_WORDS.test(name)) {
      flags.gold = true;
      return { assetClass: 'fof', subcat: 'Gold/Silver FoF', bucket: 'gold_silver', taxClass: 'other', flags };
    }
    if (/multi ?asset|asset allocation|dynamic|balanced|hybrid|allocator|passive|conservative|aggressive/i.test(name))
      return { assetClass: 'fof', subcat: 'Multi-Asset FoF', bucket: 'hybrid', taxClass: 'other', flags };
    return { assetClass: 'fof', subcat: 'Equity FoF', bucket: 'flexi_multi', taxClass: 'other', flags };
  }

  return null; // debt, liquid, ETFs, solution-oriented (lock-in), life-cycle, closed-ended...
}

/** "Parag Parikh Flexi Cap Fund - Direct Plan - Growth" -> "Parag Parikh Flexi Cap Fund" */
export function displayName(name) {
  let s = String(name || '').replace(/\s+/g, ' ').trim();
  const tail = /[\s\-–_()|,]*(direct(\s*plan)?|growth(\s*(option|plan))?|plan|option|\(g\)|dir|gr)[\s\-–_()|,]*$/i;
  for (let i = 0; i < 6; i++) {
    const next = s.replace(tail, '').trim();
    if (next === s || next.length < 6) break;
    s = next;
  }
  s = s.replace(/[\s\-–_|,(]+$/, '');
  return s === s.toUpperCase() && /[A-Z]{4}/.test(s) ? titleCase(s) : s;
}

// Words AMFI writes in capitals that should stay that way when we tidy an ALL-CAPS name
const KEEP_UPPER = new Set('SBI HDFC ICICI UTI LIC DSP PGIM IDFC HSBC ITI JM NJ WOC AMC ETF FOF FOFS ELSS US USA ESG PSU MNC BSE NSE MSCI IT II III IV TRI CPSE BFSI BHARAT NASDAQ ASEAN EM AI ESG S&P'.split(' '));
function titleCase(s) {
  return s
    .toLowerCase()
    .split(' ')
    .map((w, i) => {
      const up = w.toUpperCase();
      if (i > 0 && ['of', 'and', 'the', 'for', 'in', 'on', 'to'].includes(w)) return w;
      if (KEEP_UPPER.has(up.replace(/[^A-Z&]/g, ''))) return up;
      if (w === '&' || w === '-') return w;
      return w.replace(/(^|[(\-/])([a-z])/g, (m, a, b) => a + b.toUpperCase());
    })
    .join(' ');
}

/** Long-run anchor (% p.a.) used to damp recency bias in projections. */
export function anchorReturn(cls) {
  if (!cls) return 10;
  if (cls.subcat === 'Arbitrage') return 6.8;
  if (cls.subcat === 'Conservative Hybrid') return 8;
  if (cls.subcat === 'Equity Savings') return 8.5;
  if (cls.flags.gold) return 9;
  if (cls.flags.intl) return 11;
  if (cls.assetClass === 'hybrid' || cls.bucket === 'hybrid') return 10;
  if (cls.flags.small) return 13;
  if (cls.bucket === 'mid') return 12.5;
  return 12;
}
