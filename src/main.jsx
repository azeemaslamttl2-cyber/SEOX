import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App.jsx";
import "./index.css";
import { installChunkReload } from "./lib/chunkReload.js";
import { installAuthenticatedApiFetch } from "./lib/authenticatedApiFetch.js";

installAuthenticatedApiFetch();
installChunkReload();

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
