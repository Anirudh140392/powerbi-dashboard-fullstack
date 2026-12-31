import React from "react";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";

import { LocalizationProvider } from "@mui/x-date-pickers";
import { AdapterDayjs } from "@mui/x-date-pickers/AdapterDayjs";

import { FilterProvider } from "./utils/FilterContext";
import { AuthProvider, useAuth } from "./utils/AuthContext";
import ProtectedRoute from "./components/ProtectedRoute";
import { HelpProvider } from "./utils/HelpContext";
import { SocketProvider } from "./utils/SocketContext";
import VisitorTracker from "./components/VisitorTracker";
import ErrorBoundary from "./components/ErrorBoundary";

// Route-level code splitting keeps the initial bundle small and fast to parse.
const SalesMainPage = React.lazy(() => import("./pages/Sales/SalesMainPage"));
const WatchTower = React.lazy(() => import("./pages/ControlTower/WatchTower"));
const CategoryRca = React.lazy(() => import("./pages/Analytics/CategoryRca"));
const VolumeCohort = React.lazy(() => import("./pages/Analytics/PortfoliosAnalysis"));
const PricePerPack = React.lazy(() => import("./pages/Analytics/PricePerPack"));
const PriceAnalysis = React.lazy(() => import("./pages/Analytics/PriceAnalysis"));
const MainPerformanceMarketings = React.lazy(() => import("./pages/PerformanceMarketing/MainPerformanceMarketings"));
const ContentScoreDashboards = React.lazy(() => import("./pages/ContentScoreDashboard/ContentScoreDashboards"));
const PricingAnalysis = React.lazy(() => import("./pages/AllPricingAnalysis/PricingAnalysis"));
const MarketShares = React.lazy(() => import("./pages/AllMarketShares/MarketShares"));
const AvailablityAnalysis = React.lazy(() => import("./pages/AllAvailablityAnalysis/AvailablityAnalysis"));
const OnShelfAvailability = React.lazy(() => import("./pages/OnShelfAvailability/OnShelfAvailability"));
const VisibilityAnalysis = React.lazy(() => import("./pages/AllVisibilityAnalysis/VisibilityAnalysis"));
const PiyConcept = React.lazy(() => import("./pages/PiyConcept/PiyConcept"));
const LoginPage = React.lazy(() => import("./pages/Login/LoginPage"));
const InventeryConceptMains = React.lazy(() => import("./pages/InventeryConcept/InventeryConceptMains"));
const ScheduledReports = React.lazy(() => import("./pages/Reports/ScheduledReports"));
const DownloadReport = React.lazy(() => import("./pages/Reports/DownloadReport"));
const ReportStudio = React.lazy(() => import("./pages/ReportStudio/ReportStudio"));
const GeoIntelligenceMap = React.lazy(() => import("./pages/GeoAnalysis/GeoIntelligenceMap.jsx"));
const Insights = React.lazy(() => import("./pages/Insights/Insights"));
const CompareSkuMatrix = React.lazy(() => import("./components/ControlTower/WatchTower/CompareSkuMatrix"));
const HelpDrawer = React.lazy(() => import("./components/CommonLayout/HelpDrawer"));
const WalkthroughModal = React.lazy(() => import("./components/CommonLayout/WalkthroughModal"));
const AdminPanel = React.lazy(() => import("./pages/Admin/AdminPanel"));
const PriorityAction = React.lazy(() => import("./pages/SupplyChain/PriorityAction"));
const PDSScore = React.lazy(() => import("./pages/PDSScore/PDSScore"));
const ReviewRatingPage = React.lazy(() => import("./pages/ReviewRating/ReviewRatingPage"));
const ContentAnalysisPage = React.lazy(() => import("./pages/ContentAnalysis/ContentAnalysisPage"));
const PrimarySummaryPage = React.lazy(() => import("./pages/PrimarySummary/PrimarySummaryPage"));
const SecondarySummaryPage = React.lazy(() => import("./pages/SecondarySummary/SecondarySummaryPage"));
const AcceptInvitePage = React.lazy(() => import("./pages/Login/AcceptInvitePage"));
const SelectWorkspacePage = React.lazy(() => import("./pages/Login/SelectWorkspacePage"));
const CrossPlatformPricing = React.lazy(() => import("./pages/Analytics/CrossPlatformPricing"));
const MopAnalysis = React.lazy(() => import("./pages/Analytics/MopAnalysis"));
const ApiLogsPage = React.lazy(() => import("./pages/ApiLogs/ApiLogsPage"));
const DsTesterPage = React.lazy(() => import("../../ds_tester/frontend/DsTesterPage"));

function PageLoader() {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", minHeight: "100vh", background: "#f8fafc", color: "#64748b", fontSize: 14, fontWeight: 500 }}>
      Loading dashboard…
    </div>
  );
}

function AppContent() {
  const { isLoggedIn, user } = useAuth();

  // 🔥 NUCLEAR RESET: The 'key' attribute forces React to destroy and 
  // remount the entire FilterProvider (and all its children) whenever 
  // the user logs in or out. This ensures NO stale data leaks.
  const sessionKey = isLoggedIn ? (user?.email || "authenticated") : "guest";

  return (
    <>
      <VisitorTracker />
      <HelpProvider>
        <FilterProvider key={sessionKey}>
        <SocketProvider>
          <React.Suspense fallback={<PageLoader />}>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/accept-invite" element={<AcceptInvitePage />} />
            <Route path="/select-workspace" element={
              <ProtectedRoute>
                <SelectWorkspacePage />
              </ProtectedRoute>
            } />

            <Route path="/" element={<Navigate to="/watch-tower" replace />} />

            <Route path="/cross-platform-pricing" element={
              <ProtectedRoute>
                <CrossPlatformPricing />
              </ProtectedRoute>
            } />

            <Route path="/mop-analysis" element={
              <ProtectedRoute>
                <MopAnalysis />
              </ProtectedRoute>
            } />


            <Route path="/watch-tower" element={
              <ProtectedRoute>
                <WatchTower />
              </ProtectedRoute>
            } />

            <Route path="/report-studio" element={
              <ProtectedRoute>
                <ReportStudio />
              </ProtectedRoute>
            } />

            <Route path="/market-share" element={
              <ProtectedRoute>
                <MarketShares />
              </ProtectedRoute>
            } />

            <Route path="/availability-analysis" element={
              <ProtectedRoute>
                <AvailablityAnalysis />
              </ProtectedRoute>
            } />

            <Route path="/on-shelf-availability" element={
              <ProtectedRoute>
                <OnShelfAvailability />
              </ProtectedRoute>
            } />

            <Route path="/visibility-anlysis" element={
              <ProtectedRoute>
                <VisibilityAnalysis />
              </ProtectedRoute>
            } />

            <Route path="/visibility-analysis" element={
              <ProtectedRoute>
                <VisibilityAnalysis />
              </ProtectedRoute>
            } />

            <Route path="/pricing-analysis" element={
              <ProtectedRoute>
                <PricingAnalysis />
              </ProtectedRoute>
            } />

            <Route path="/performance-marketing" element={
              <ProtectedRoute>
                <MainPerformanceMarketings />
              </ProtectedRoute>
            } />

            <Route path="/inventory" element={
              <ProtectedRoute>
                <InventeryConceptMains />
              </ProtectedRoute>
            } />

            <Route path="/content-score" element={
              <ProtectedRoute>
                <ContentScoreDashboards />
              </ProtectedRoute>
            } />

            <Route path="/content-analysis" element={
              <ProtectedRoute>
                <ContentAnalysisPage />
              </ProtectedRoute>
            } />

            <Route path="/category-rca" element={
              <ProtectedRoute>
                <CategoryRca />
              </ProtectedRoute>
            } />

            <Route path="/price-per-pack" element={
              <ProtectedRoute>
                <PricePerPack />
              </ProtectedRoute>
            } />

            <Route path="/volume-cohort" element={
              <ProtectedRoute>
                <VolumeCohort />
              </ProtectedRoute>
            } />

            <Route path="/insights" element={
              <ProtectedRoute>
                <Insights />
              </ProtectedRoute>
            } />

            <Route path="/sales" element={
              <ProtectedRoute>
                <SalesMainPage />
              </ProtectedRoute>
            } />

            <Route path="/scheduled-reports" element={
              <ProtectedRoute>
                <ScheduledReports />
              </ProtectedRoute>
            } />

            <Route path="/download-report" element={
              <ProtectedRoute>
                <DownloadReport />
              </ProtectedRoute>
            } />

            <Route path="/geo-intelligence" element={
              <ProtectedRoute>
                <GeoIntelligenceMap />
              </ProtectedRoute>
            } />

            <Route path="/compare-skus" element={
              <ProtectedRoute>
                <CompareSkuMatrix onClose={() => window.history.back()} />
              </ProtectedRoute>
            } />

            <Route path="/priority-action" element={
              <ProtectedRoute>
                <PriorityAction />
              </ProtectedRoute>
            } />

            <Route path="/pds-score" element={
              <ProtectedRoute>
                <PDSScore />
              </ProtectedRoute>
            } />

            <Route path="/review-rating" element={
              <ProtectedRoute>
                <ReviewRatingPage />
              </ProtectedRoute>
            } />

            <Route path="/primary-overview" element={
              <ProtectedRoute>
                <PrimarySummaryPage />
              </ProtectedRoute>
            } />

            <Route path="/secondary-overview" element={
              <ProtectedRoute>
                <SecondarySummaryPage />
              </ProtectedRoute>
            } />

            <Route path="/admin" element={
              <ProtectedRoute adminOnly={true}>
                <AdminPanel />
              </ProtectedRoute>
            } />

            <Route path="/api-logs" element={
              <ProtectedRoute adminOnly={true}>
                <ApiLogsPage />
              </ProtectedRoute>
            } />

            <Route path="/ds-tester" element={
              <ProtectedRoute adminOnly={true}>
                <ErrorBoundary title="DS Tester is unavailable">
                  <React.Suspense fallback={<div className="p-8 text-slate-500">Loading DS Tester…</div>}>
                    <DsTesterPage />
                  </React.Suspense>
                </ErrorBoundary>
              </ProtectedRoute>
            } />

            {/* Catch-all fallback */}
            <Route path="*" element={<Navigate to="/watch-tower" replace />} />
          </Routes>
          </React.Suspense>
          {isLoggedIn && (
            <React.Suspense fallback={null}>
              <HelpDrawer />
              <WalkthroughModal />
            </React.Suspense>
          )}
        </SocketProvider>
      </FilterProvider>
    </HelpProvider>
    </>
  );
}

export default function App() {
  return (
    <LocalizationProvider dateAdapter={AdapterDayjs}>
      <AuthProvider>
        <BrowserRouter>
          <AppContent />
        </BrowserRouter>
      </AuthProvider>
    </LocalizationProvider>
  );
}
