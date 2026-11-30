import { useCallback, useEffect, useRef, useState } from "react";
import { useSelectedProjectDomain } from "./useSelectedProjectDomain.js";
import { projectIdFor } from "./useTechSeoToolResult.js";
import {
  fetchSuggestions,
  generateSuggestions,
  updateRecommendationStatus,
} from "../lib/aiSuggestionsApi.js";

const ERROR_BY_STATUS = {
  no_key: "The active AI provider is not configured or its saved key was rejected. Check Settings > AI Integrations.",
  busy: "An analysis is already running for this module.",
  rate_limited: "Too many requests. Try again later.",
  invalid_output: "The AI returned an unusable answer. Try again.",
  model_error: "The AI service is unavailable. Try again later.",
  no_data: "Run this audit first so there is data to analyze.",
  bad_response: "The server returned an unreadable response.",
};

const FALLBACK_ERROR = "Something went wrong. Try again.";

function errorMessage(error) {
  return ERROR_BY_STATUS[error?.status] || error?.message || FALLBACK_ERROR;
}

export function useAiSuggestions(moduleId) {
  const { project, projectUrl } = useSelectedProjectDomain();
  const projectId = projectIdFor(project, projectUrl);
  const projectName = project?.name || project?.title || "";

  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState("");
  const [data, setData] = useState(null);
  const [statuses, setStatuses] = useState({});

  const requestRef = useRef(0);
  const generatingRef = useRef(false);
  const dataRef = useRef(null);
  dataRef.current = data;
  const statusesRef = useRef({});
  const updateStatuses = useCallback((next) => {
    statusesRef.current = next;
    setStatuses(next);
  }, []);

  const apply = useCallback((body) => {
    setData(body?.hasResult === false || !body?.analysis ? { ...body, analysis: null } : body);
    updateStatuses(body?.statuses || {});
  }, [updateStatuses]);

  useEffect(() => {
    const id = ++requestRef.current;
    setError("");
    setData(null);
    updateStatuses({});
    generatingRef.current = false;
    setGenerating(false);
    if (!moduleId || !projectId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    fetchSuggestions(moduleId, projectId)
      .then((body) => {
        if (requestRef.current !== id) return;
        apply(body);
      })
      .catch((err) => {
        if (requestRef.current !== id) return;
        setError(errorMessage(err));
      })
      .finally(() => {
        if (requestRef.current === id) setLoading(false);
      });
    return () => {
      // Invalidate in-flight requests on dependency change or unmount.
      requestRef.current += 1;
    };
  }, [moduleId, projectId, apply, updateStatuses]);

  const generate = useCallback(async () => {
    if (generatingRef.current || !moduleId || !projectId) return;
    const id = requestRef.current;
    generatingRef.current = true;
    setGenerating(true);
    setError("");
    try {
      const body = await generateSuggestions(moduleId, { projectId, projectUrl, projectName });
      if (requestRef.current !== id) return;
      if (body?.status === "no_data") {
        setError(ERROR_BY_STATUS.no_data);
        // Flip the panel into the "run the audit first" state for this session.
        setData((prev) => ({ ...(prev || {}), hasResult: false, analysis: null }));
        return;
      }
      if (!body?.analysis) {
        setError(ERROR_BY_STATUS.bad_response);
        return;
      }
      apply(body);
    } catch (err) {
      if (requestRef.current === id) setError(errorMessage(err));
    } finally {
      if (requestRef.current === id) {
        generatingRef.current = false;
        setGenerating(false);
      }
    }
  }, [moduleId, projectId, projectUrl, projectName, apply]);

  const setStatus = useCallback(async (recommendationId, status) => {
    const analysisId = dataRef.current?.analysis?.id;
    if (!analysisId) {
      setError("Generate suggestions first.");
      return;
    }
    const id = requestRef.current;
    const previous = statusesRef.current[recommendationId];
    updateStatuses({ ...statusesRef.current, [recommendationId]: status });
    try {
      await updateRecommendationStatus(analysisId, recommendationId, status);
    } catch (err) {
      if (requestRef.current !== id) return;
      // Only roll back if no later change has replaced our optimistic value.
      if (statusesRef.current[recommendationId] === status) {
        const next = { ...statusesRef.current };
        if (previous === undefined) delete next[recommendationId];
        else next[recommendationId] = previous;
        updateStatuses(next);
      }
      setError(errorMessage(err));
    }
  }, [updateStatuses]);

  return {
    loading,
    generating,
    error,
    analysis: data?.analysis || null,
    statuses,
    stale: Boolean(data?.stale),
    auditAvailable: Boolean(data?.analysis) || data?.hasResult === true,
    hasAnalysis: Boolean(data?.analysis),
    history: data?.history || [],
    generate,
    setStatus,
  };
}
