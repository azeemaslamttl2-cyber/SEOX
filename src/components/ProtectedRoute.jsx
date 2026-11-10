import { useEffect, useState } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "../context/AuthContext.jsx";
import PageLoader from "./PageLoader.jsx";
import CompleteProfileModal from "./CompleteProfileModal.jsx";
import { needsProfile } from "../lib/profileGate.js";

export default function ProtectedRoute({ children, requireAdmin = false }) {
  const { user, loading, isAdmin } = useAuth();
  const location = useLocation();
  // Saving the profile flips profileCompleted, which would unmount the modal
  // before its optional passkey step. Latch it open until it calls onDone.
  const [promptOpen, setPromptOpen] = useState(false);
  const mustComplete = needsProfile(user);

  useEffect(() => {
    if (mustComplete) setPromptOpen(true);
  }, [mustComplete]);

  // The auth gate uses the same loader as every routed page, full height
  // because there is no shell to sit inside yet.
  if (loading) {
    return <PageLoader fullScreen label="Signing you in..." />;
  }

  if (!user) {
    return <Navigate to="/login" replace state={{ from: location }} />;
  }

  if (requireAdmin && !isAdmin) {
    return <Navigate to="/dashboard" replace />;
  }

  if (mustComplete || promptOpen) {
    return (
      <>
        {children}
        <CompleteProfileModal user={user} onDone={() => setPromptOpen(false)} />
      </>
    );
  }

  return children;
}
