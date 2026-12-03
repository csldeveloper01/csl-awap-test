import { useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { fetchPublicAppearanceConfig } from './api/assessment';
import { setStoredAdvancedAnimations } from './utils/adminTheme';

import { AssessmentRegisterPage } from './pages/assessment/AssessmentRegisterPage';
import PublicDriveLandingPage from './pages/assessment/PublicDriveLandingPage';
import { AssessmentInstructionsPage } from './pages/assessment/AssessmentInstructionsPage';
import { AssessmentExamPage } from './pages/assessment/AssessmentExamPage';
import { AssessmentResultsPage } from './pages/assessment/AssessmentResultsPage';
import { CSLAdminPortalPage } from './pages/admin/CSLAdminPortalPage';

export default function App() {
  useEffect(() => {
    fetchPublicAppearanceConfig()
      .then((cfg) => {
        if (typeof cfg?.enable_advanced_animations === 'boolean') {
          setStoredAdvancedAnimations(cfg.enable_advanced_animations);
        }
      })
      .catch(() => {
        // Offline/sandbox default remains active cleanly
      });
  }, []);

  return (
    <BrowserRouter>
      <Routes>
        {/* Default Route: Student Assessment Portal Entry */}
        <Route path="/" element={<AssessmentRegisterPage />} />

        {/* Assessment Student Journey */}
        <Route path="/drive/:driveCode" element={<PublicDriveLandingPage />} />
        <Route path="/assessment" element={<AssessmentRegisterPage />} />
        <Route path="/assessment/register" element={<AssessmentRegisterPage />} />
        <Route path="/assessment/select" element={<AssessmentRegisterPage initialStep="select_assessment" />} />
        <Route path="/assessment/instructions" element={<AssessmentInstructionsPage />} />
        <Route path="/assessment/exam/:attemptId" element={<AssessmentExamPage />} />
        <Route path="/assessment/results/:attemptId" element={<AssessmentResultsPage />} />

        {/* Dedicated React CSL Admin Panel */}
        <Route path="/csl-admin" element={<CSLAdminPortalPage />} />
        <Route path="/csl-admin/*" element={<CSLAdminPortalPage />} />

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
