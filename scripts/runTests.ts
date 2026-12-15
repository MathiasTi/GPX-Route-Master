import { runGpxUtilsTests } from '../tests/gpxUtils.test';
import { runResponsiveAndPerformanceTests } from '../tests/responsiveAndPerformance.test';
import { runStorageAndArchitectureTests } from '../tests/storageAndArchitecture.test';
import { runIntensiveAnalysisTests } from '../tests/intensiveAnalysis.test';
import { runNavigationShortcutsTests } from '../tests/navigationShortcuts.test';
import { runGradientAnomalyTests } from '../tests/gradientAnomaly.test';
import { runRealWorldBenchmarkTests } from '../tests/realWorldBenchmarks.test';
import { runSecurityTests } from '../tests/security.test';
import { runTerrainHoverPreviewTests } from '../tests/terrainHoverPreview.test';
import { runSportMetricsGlossaryTests } from '../tests/sportMetricsGlossary.test';
import { runKeyboardShortcutsModalTests } from '../tests/keyboardShortcutsModal.test';
import { runWorkspaceSummaryDashboardTests } from '../tests/workspaceSummaryDashboard.test';
import { runCleanArchitectureDomainTests } from '../tests/cleanArchitectureDomain.test';
import { runOfflineCacheEngineTests } from '../tests/offlineCacheEngine.test';
import { runPointMetricsEngineTests } from '../tests/pointMetricsEngine.test';
import { runSafeJsonTests } from '../tests/safeJson.test';
import { runSafeTimeTests } from '../tests/safeTime.test';
import { runMobileTelemetryPillTests } from '../tests/mobileTelemetryPill.test';
import { runCleanArchitecturePortsAdaptersTests } from '../tests/cleanArchitecturePortsAdapters.test';
import { runPowerZonesTests } from '../tests/powerZones.test';
import { runGarminSessionKeyTests } from '../tests/garminSessionKey.test';
import { runActivitiesCatalogTests } from '../tests/activitiesCatalog.test';
import { runUrlGpxImporterTests } from '../tests/urlGpxImporter.test';
import { runKomootVersioningTests } from '../tests/komootVersioning.test';
import { runMapZoomTests } from '../tests/mapZoom.test';
import { runGarminStepsSyncTests } from '../tests/garminStepsSync.test';
import { runWorkspaceQoLTests } from '../tests/workspaceQoL.test';
import { runMobileAndRoutingTests } from '../tests/mobileAndRouting.test';
import { runSportsMetricsEngineTests } from '../tests/sportsMetricsEngine.test';
import { runTrainingPlanAndFtpTests } from '../tests/trainingPlanAndFtp.test';
import { runDailyWorkoutAndFitExportTests } from '../tests/dailyWorkoutAndFitExport.test';
import { runAnalysisReportAndClimbHistoryTests } from '../tests/analysisReportAndClimbHistory.test';
import { runDualSportAdviceAndBugFixesTests } from '../tests/dualSportAdviceAndBugFixes.test';
import { runAutoDeployAndBuildMetadataTests } from '../tests/autoDeployAndBuildMetadata.test';
import { runAdvancedTrainingAnalyticsTests } from '../tests/advancedTrainingAnalytics.test';
import { runTrainingStudioAndScienceTests } from '../tests/trainingStudioAndScience.test';
import { runGarminConnectPasteKitTests } from '../tests/garminConnectPasteKit.test';
import { runRouteCutterAndVoiceTests } from '../tests/routeCutterAndVoice.test';
import { runPerformanceAndResilienceTests } from '../tests/performanceAndResilience.test';
import { runAnalyticsAccuracyAndUnificationTests } from '../tests/analyticsAccuracyAndUnification.test';
import { runQoLAndAccuracyUpgradeTests } from '../tests/qolAndAccuracyUpgrade.test';

async function main() {
  try {
    console.log('🚀 Running Full GPX Route Master Test Suite...\n');
    const gpxSuccess = runGpxUtilsTests();
    const perfSuccess = runResponsiveAndPerformanceTests();
    const storageResult = runStorageAndArchitectureTests();
    const storageSuccess = storageResult.failed === 0;
    const intensiveSuccess = runIntensiveAnalysisTests();
    const navSuccess = runNavigationShortcutsTests();
    const anomalySuccess = runGradientAnomalyTests();
    const benchmarkSuccess = runRealWorldBenchmarkTests();
    const securitySuccess = runSecurityTests();
    const hoverPreviewSuccess = runTerrainHoverPreviewTests();
    const glossarySuccess = runSportMetricsGlossaryTests();
    const shortcutsSuccess = runKeyboardShortcutsModalTests();
    const workspaceDashboardSuccess = runWorkspaceSummaryDashboardTests();
    const cleanArchSuccess = runCleanArchitectureDomainTests();
    const portsAdaptersSuccess = await runCleanArchitecturePortsAdaptersTests();
    const offlineCacheSuccess = runOfflineCacheEngineTests();
    const pointMetricsSuccess = runPointMetricsEngineTests();
    const safeJsonSuccess = runSafeJsonTests();
    const safeTimeSuccess = runSafeTimeTests();
    const mobilePillSuccess = runMobileTelemetryPillTests();
    const powerZonesSuccess = runPowerZonesTests();
    const garminSessionKeySuccess = await runGarminSessionKeyTests();
    const activitiesCatalogSuccess = await runActivitiesCatalogTests();
    const urlImporterSuccess = await runUrlGpxImporterTests();
    const komootVersioningSuccess = runKomootVersioningTests();
    const mapZoomSuccess = runMapZoomTests();
    const garminStepsSyncSuccess = await runGarminStepsSyncTests();
    const workspaceQoLSuccess = await runWorkspaceQoLTests();
    const mobileAndRoutingSuccess = runMobileAndRoutingTests();
    const sportsMetricsSuccess = runSportsMetricsEngineTests();
    const trainingPlanAndFtpSuccess = runTrainingPlanAndFtpTests();
    const dailyWorkoutAndFitSuccess = runDailyWorkoutAndFitExportTests();
    const analysisReportAndClimbHistorySuccess = runAnalysisReportAndClimbHistoryTests();
    const dualSportAdviceAndBugFixesSuccess = runDualSportAdviceAndBugFixesTests();
    const autoDeployAndBuildMetadataSuccess = runAutoDeployAndBuildMetadataTests();
    const advancedTrainingAnalyticsSuccess = runAdvancedTrainingAnalyticsTests();
    const trainingStudioAndScienceSuccess = runTrainingStudioAndScienceTests();
    const garminConnectPasteKitSuccess = runGarminConnectPasteKitTests();
    const routeCutterAndVoiceSuccess = runRouteCutterAndVoiceTests();
    const performanceAndResilienceSuccess = await runPerformanceAndResilienceTests();
    const analyticsAccuracySuccess = runAnalyticsAccuracyAndUnificationTests();
    const qolAndAccuracySuccess = runQoLAndAccuracyUpgradeTests();

    if (!gpxSuccess || !perfSuccess || !storageSuccess || !intensiveSuccess || !navSuccess || !anomalySuccess || !benchmarkSuccess || !securitySuccess || !hoverPreviewSuccess || !glossarySuccess || !shortcutsSuccess || !workspaceDashboardSuccess || !cleanArchSuccess || !portsAdaptersSuccess || !offlineCacheSuccess || !pointMetricsSuccess || !safeJsonSuccess || !safeTimeSuccess || !mobilePillSuccess || !powerZonesSuccess || !garminSessionKeySuccess || !activitiesCatalogSuccess || !urlImporterSuccess || !komootVersioningSuccess || !mapZoomSuccess || !garminStepsSyncSuccess || !workspaceQoLSuccess || !mobileAndRoutingSuccess || !sportsMetricsSuccess || !trainingPlanAndFtpSuccess || !dailyWorkoutAndFitSuccess || !analysisReportAndClimbHistorySuccess || !dualSportAdviceAndBugFixesSuccess || !autoDeployAndBuildMetadataSuccess || !advancedTrainingAnalyticsSuccess || !trainingStudioAndScienceSuccess || !garminConnectPasteKitSuccess || !routeCutterAndVoiceSuccess || !performanceAndResilienceSuccess || !analyticsAccuracySuccess || !qolAndAccuracySuccess) {
      console.error('❌ One or more test suites failed.');
      process.exit(1);
    } else {
      console.log('🎉 All test suites passed successfully (100% GREEN)!');
      process.exit(0);
    }
  } catch (err) {
    console.error('Fatal error running unit tests:', err);
    process.exit(1);
  }
}

main();
