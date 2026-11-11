# task-ux report
- Login: all paths land on /dashboard via src/lib/postLoginRoute.js (getPostLoginPath); /login while signed in redirects to /dashboard.
- Zero-project rule kept in DashboardGate (App.jsx) via shouldRedirectToImport; Dashboard/Cancel links on /projects/add pass state.fromImport so they do not bounce back.
- AddProject: Dashboard link + Cancel button (top bar).
- NewProject.jsx left unchanged (Cancel already goes to /auditor, or /dashboard in checks mode).
- Studio: Start button + empty state with explanation; ProjectsList per-project "AI Content Studio" action selects project and navigates to /studio/overview.
- Dashboard project switcher not changed.
