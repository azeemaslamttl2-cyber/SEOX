import { useCallback, useEffect, useRef, useState } from "react";
import { useSelectedProjectDomain } from "./useSelectedProjectDomain.js";
import { projectIdFor } from "./useTechSeoToolResult.js";
import {
  fetchSuggestions,
  generateSuggestions,
  updateRecommendationStatus,
} from "../lib/aiSuggestionsApi.js";

const ERROR_BY_STATUS = {
  no_key: "DeepSeek is not configured or the saved key was rejected. Check DeepSeek Settings.",
  busy: "An analysis is already running for this module.",
  rate_limited: "Too many requests. Try again later.",
  invalid_output: "The AI returned an unusable answer. Try again.",
  model_error: "The AI service is unavailable. Try again later.",
};

function errorMessage(error) {
  return ERROR_BY_STATUS[error?.status] || error?.message || "Something went wrong. Try again.";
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

  const apply = useCallback((body) => {
    setData(body?.hasResult === false || !body?.analysis ? { ...body, analysis: null } : body);
    setStatuses(body?.statuses || {});
  }, []);

  useEffect(() => {
    const id = ++requestRef.current;
    setError("");
    setData(null);
    setStatuses({});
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
  }, [moduleId, projectId, apply]);

  const generate = useCallback(async () => {
    if (generatingRef.current || !moduleId || !projectId) return;
    const id = requestRef.current;
    generatingRef.current = true;
    setGenerating(true);
    setError("");
    try {
      const body = await generateSuggestions(moduleId, { projectId, projectUrl, projectName });
      if (requestRef.current !== id) return;
      if (body?.status === "no_data" || !body?.analysis) {
        setError(body?.message || "Run this audit first so there is data to analyze.");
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
    if (!analysisId) return;
    const id = requestRef.current;
    let previous;
    setStatuses((current) => {
      previous = current[recommendationId];
      return { ...current, [recommendationId]: status };
    });
    try {
      await updateRecommendationStatus(analysisId, recommendationId, status);
    } catch (err) {
      if (requestRef.current !== id) return;
      setStatuses((current) => {
        const next = { ...current };
        if (previous === undefined) delete next[recommendationId];
        else next[recommendationId] = previous;
        return next;
      });
      setError(errorMessage(err));
    }
  }, []);

  return {
    loading,
    generating,
    error,
    analysis: data?.analysis || null,
    statuses,
    stale: Boolean(data?.stale),
    hasResult: Boolean(data?.analysis),
    history: data?.history || [],
    generate,
    setStatus,
  };
}
