import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "../context/AuthContext.jsx";
import PageLoader from "./PageLoader.jsx";

export default function ProtectedRoute({ children, requireAdmin = false }) {
  const { user, loading, isAdmin, canRoute } = useAuth();
  const location = useLocation();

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

  // Page-level access control (the API enforces the same rules independently).
  if (!requireAdmin && !canRoute(location.pathname)) {
    return (
      <div className="mx-auto mt-24 max-w-md rounded-2xl border border-white/10 bg-white/[0.03] p-8 text-center">
        <h1 className="font-display text-xl font-bold text-white">Access denied</h1>
        <p className="mt-2 text-sm text-white/60">
          Your role does not include access to this area. Ask an administrator if you need it.
        </p>
        <a href="/dashboard" className="ui-button ui-button-primary mt-5 inline-flex">Back to dashboard</a>
      </div>
    );
  }

  return children;
}
