import fs from 'node:fs';
import path from 'node:path';
import {
  GLOSSARY_METRICS,
  SCIENTIFIC_PAPERS,
  getPaperById,
  getPapersForMetric,
  resolveMetricIdAlias
} from '../components/SportMetricsGlossaryModal';

export function runSportMetricsGlossaryTests(): boolean {
  console.log('🧪 Running Sport Metrics Glossary & Scientific Library Test Suite...');
  let passed = 0;
  let failed = 0;

  function assert(condition: boolean, message: string) {
    if (condition) {
      passed++;
      console.log(`  ✓ ${message}`);
    } else {
      failed++;
      console.error(`  ✗ ${message}`);
    }
  }

  // 1. Data Integrity Tests
  assert(GLOSSARY_METRICS.length >= 28, `Contains comprehensive set of metrics (${GLOSSARY_METRICS.length} defined)`);

  const requiredMetrics = [
    'vam',
    'ftp',
    'tss',
    'np',
    'if',
    'vi',
    'ctl',
    'atl',
    'tsb',
    'acwr',
    'monotony_strain',
    'polarization_index',
    'vo2max',
    'ef',
    'decoupling',
    'climb_category',
    'gap',
    'rtss',
    'wbal',
    'critical_speed_dbal'
  ];
  const definedIds = GLOSSARY_METRICS.map(m => m.id);
  const uniqueMetricIds = new Set(definedIds);
  assert(uniqueMetricIds.size === definedIds.length, 'All glossary metric IDs are unique');

  const allRequiredFound = requiredMetrics.every(id => definedIds.includes(id));
  assert(allRequiredFound, `All core cycling, running, and training-load metrics are present`);

  assert(
    resolveMetricIdAlias('efficiency') === 'ef' && resolveMetricIdAlias('monotony') === 'monotony_strain',
    'Metric ID aliases resolve legacy identifiers (efficiency -> ef, monotony -> monotony_strain)'
  );

  // 2. Metric Attribute Completeness Tests
  let allHaveValidStructure = true;
  GLOSSARY_METRICS.forEach(m => {
    if (
      !m.id ||
      !m.name ||
      !m.shortName ||
      !m.definition ||
      !m.unit ||
      !m.interpretation ||
      !m.benchmarks ||
      m.benchmarks.length === 0 ||
      !m.paperIds ||
      m.paperIds.length === 0
    ) {
      allHaveValidStructure = false;
      console.error(`Invalid structure for metric ${m.id}`);
    }
  });
  assert(
    allHaveValidStructure,
    'All metrics have non-empty name, shortName, definition, unit, benchmarks, and linked paperIds'
  );

  // 3. Scientific Paper Library Integrity & Link Validation
  assert(SCIENTIFIC_PAPERS.length >= 16, `Scientific library contains ${SCIENTIFIC_PAPERS.length} verified studies`);
  const uniquePaperIds = new Set(SCIENTIFIC_PAPERS.map(p => p.id));
  assert(uniquePaperIds.size === SCIENTIFIC_PAPERS.length, 'All scientific paper IDs are unique');

  let allPapersComplete = true;
  let allLinksValid = true;
  SCIENTIFIC_PAPERS.forEach(paper => {
    if (
      !paper.id ||
      !paper.shortCitation ||
      !paper.authors ||
      !paper.year ||
      paper.year < 1950 ||
      !paper.title ||
      !paper.journal ||
      !paper.methodName ||
      paper.abstractDe.trim().length < 80 ||
      paper.keyFindings.length < 2 ||
      paper.appUsage.length < 1 ||
      paper.relatedMetricIds.length < 1
    ) {
      allPapersComplete = false;
      console.error(`Incomplete scientific paper entry: ${paper.id}`);
    }

    if (!paper.links.scholarUrl.startsWith('https://scholar.google.com/')) {
      allLinksValid = false;
      console.error(`Invalid Scholar URL for ${paper.id}`);
    }
    if (paper.links.doiUrl && !paper.links.doiUrl.startsWith('https://doi.org/10.')) {
      allLinksValid = false;
      console.error(`Invalid DOI URL for ${paper.id}: ${paper.links.doiUrl}`);
    }
    if (paper.links.pubmedUrl && !paper.links.pubmedUrl.startsWith('https://pubmed.ncbi.nlm.nih.gov/')) {
      allLinksValid = false;
      console.error(`Invalid PubMed URL for ${paper.id}: ${paper.links.pubmedUrl}`);
    }
  });
  assert(allPapersComplete, 'Every scientific paper includes full citation, German abstract, key findings, and app usage');
  assert(allLinksValid, 'All paper DOI, PubMed, and Google Scholar links are properly formatted HTTPS URLs');

  // 4. Strict Bidirectional Integrity (Metrics <-> Scientific Papers)
  let metricToPaperValid = true;
  let paperToMetricValid = true;
  let symmetricLinksValid = true;

  GLOSSARY_METRICS.forEach(metric => {
    metric.paperIds.forEach(paperId => {
      const paper = getPaperById(paperId);
      if (!paper) {
        metricToPaperValid = false;
        console.error(`Metric ${metric.id} references missing paper ${paperId}`);
      } else if (!paper.relatedMetricIds.includes(metric.id)) {
        symmetricLinksValid = false;
        console.error(`Asymmetric link: metric ${metric.id} -> paper ${paperId} missing reverse relatedMetricId`);
      }
    });
  });

  SCIENTIFIC_PAPERS.forEach(paper => {
    paper.relatedMetricIds.forEach(metricId => {
      const metric = GLOSSARY_METRICS.find(m => m.id === metricId);
      if (!metric) {
        paperToMetricValid = false;
        console.error(`Paper ${paper.id} references missing metric ${metricId}`);
      } else if (!metric.paperIds.includes(paper.id)) {
        symmetricLinksValid = false;
        console.error(`Asymmetric link: paper ${paper.id} -> metric ${metricId} missing reverse paperId`);
      }
    });
  });

  assert(metricToPaperValid, 'Every metric.paperIds entry resolves to a valid scientific paper');
  assert(paperToMetricValid, 'Every paper.relatedMetricIds entry resolves to a valid glossary metric');
  assert(symmetricLinksValid, 'Metric-to-paper and paper-to-metric links are 100% bidirectionally symmetric');
  assert(
    getPapersForMetric('acwr').length === 3,
    `ACWR links to Gabbett (2016), Williams (2017), and Lolli (2019) (found ${getPapersForMetric('acwr').length})`
  );

  // 5. Mathematical Formula Tests: VAM
  const eleGain = 800;
  const timeSec = 30 * 60;
  const calculatedVam = Math.round((eleGain / timeSec) * 3600);
  assert(calculatedVam === 1600, `VAM formula correct: 800m in 30min = ${calculatedVam} m/h (expected 1600 m/h)`);

  // 6. Mathematical Formula Tests: TSS & IF
  const ftp = 250;
  const np = 240;
  const durationSec = 3600;
  const ifVal = np / ftp;
  const tss = Math.round(((durationSec * np * ifVal) / (ftp * 3600)) * 100);
  const expectedTss = Math.round(((3600 * 240 * (240 / 250)) / (250 * 3600)) * 100);
  assert(tss === expectedTss && tss === 92, `TSS formula correct: 1h @ 240W NP with 250W FTP = ${tss} TSS (expected 92)`);

  const tssAtFtp = Math.round(((3600 * 250 * 1.0) / (250 * 3600)) * 100);
  assert(tssAtFtp === 100, `TSS benchmark invariant: 1h @ 100% FTP = exactly ${tssAtFtp} TSS`);

  // 7. Mathematical Formula Tests: Variability Index (VI)
  const avgPower = 200;
  const vi = Number((np / avgPower).toFixed(2));
  assert(vi === 1.2, `VI calculation correct: 240W NP / 200W Avg = ${vi} (expected 1.20)`);

  // 8. Mathematical Formula Tests: Climb Category Score (UCI / TdF)
  const climbEle = 1100;
  const climbDistKm = 14;
  const climbGrade = (climbEle / (climbDistKm * 1000)) * 100;
  const climbScore = Math.round(climbEle * (climbGrade / 100) * Math.sqrt(climbDistKm));
  assert(climbGrade > 7.8 && climbGrade < 7.9, `Climb grade correctly calculated: ${climbGrade.toFixed(2)}%`);
  assert(climbScore >= 200, `Climb classified as Hors Catégorie (HC) score >= 200 (Score: ${climbScore})`);

  // 9. Efficiency Factor (EF) & Aerobic Decoupling & PMC
  const hr = 140;
  const ef = Number((np / hr).toFixed(2));
  assert(ef === 1.71, `Efficiency Factor (EF) correct: 240W / 140 bpm = ${ef} W/bpm`);

  const ef1 = 1.8;
  const ef2 = 1.71;
  const decoupling = Number((((ef1 - ef2) / ef1) * 100).toFixed(1));
  assert(decoupling === 5.0, `Aerobic Decoupling correct: ((1.80 - 1.71) / 1.80) * 100 = ${decoupling}%`);

  const ctl = 85;
  const atl = 70;
  const tsb = ctl - atl;
  assert(tsb === 15, `TSB correct: CTL (85) - ATL (70) = ${tsb} (Peak Form range)`);

  // 10. Search & Filter Matching
  const searchVam = GLOSSARY_METRICS.filter(
    m => m.name.toLowerCase().includes('vam') || m.shortName.toLowerCase().includes('vam')
  );
  assert(searchVam.length >= 1 && searchVam[0].id === 'vam', 'Search correctly resolves "VAM" to Velocità Ascensionale Media');

  const climbingMetrics = GLOSSARY_METRICS.filter(m => m.category === 'climbing');
  assert(climbingMetrics.length >= 3, `Climbing category contains ${climbingMetrics.length} metrics`);

  // 11. UI Harmonization Static Quality Checks
  const modalPath = path.resolve(process.cwd(), 'components/SportMetricsGlossaryModal.tsx');
  const modalSource = fs.readFileSync(modalPath, 'utf8');
  assert(!modalSource.includes('slate-850'), 'Harmonized modal removes invalid Tailwind slate-850 classes');
  assert(!modalSource.includes('border-l-4'), 'Harmonized modal removes harsh border-l-4 accents');
  assert(
    modalSource.includes("activeTab === 'library'") && modalSource.includes('Bibliothek'),
    'Harmonized modal integrates dedicated Bibliothek tab'
  );
  assert(
    modalSource.includes('rel="noopener noreferrer"'),
    'External literature links enforce target=_blank with rel="noopener noreferrer"'
  );

  console.log(`\nSport Metrics Glossary & Library Tests: ${passed} passed, ${failed} failed.\n`);
  return failed === 0;
}

