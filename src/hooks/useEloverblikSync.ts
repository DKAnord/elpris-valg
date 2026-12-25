import { useCallback, useEffect, useRef, useState } from "react";
import { formatIsoDateLocalDk } from "../components/uiHelpers.ts";
import type {
  EloverblikMeteringPoint,
  EloverblikTokenResponse,
  PriceArea,
  WindowYears,
} from "../types/domain.ts";
import {
  isAbortError,
  isSessionExpired,
  isUnauthorizedError,
  readApiErrorDetail,
  readStoredSession,
  writeStoredSession,
  type EloverblikSession,
} from "./elprisDataHelpers.ts";
import {
  syncEloverblikMeteringPointFlow,
  type EloverblikChargesSyncStatus,
  type EloverblikSyncFlowOutput,
} from "./eloverblikSyncFlow.ts";

export {
  syncEloverblikMeteringPointFlow,
  type EloverblikChargesSyncStatus,
  type EloverblikSyncFlowOutput,
};

export interface UseEloverblikSyncOptions {
  priceAreaRef: React.RefObject<PriceArea>;
  onSynced: (result: EloverblikSyncFlowOutput, years: WindowYears) => void;
  onSessionCleared?: () => void;
}

export function useEloverblikSync(options: UseEloverblikSyncOptions) {
  const { priceAreaRef, onSynced, onSessionCleared } = options;

  const [eloverblikSession, setEloverblikSession] = useState<EloverblikSession | null>(
    readStoredSession,
  );
  const [eloverblikMeteringPoints, setEloverblikMeteringPoints] = useState<
    EloverblikMeteringPoint[]
  >([]);
  const [eloverblikLoading, setEloverblikLoading] = useState<boolean>(false);
  const [eloverblikSyncing, setEloverblikSyncing] = useState<boolean>(false);
  const [eloverblikError, setEloverblikError] = useState<string | null>(null);

  const authRequestIdRef = useRef<number>(0);
  const authAbortRef = useRef<AbortController | null>(null);
  const syncRequestIdRef = useRef<number>(0);
  const syncAbortRef = useRef<AbortController | null>(null);

  const invalidateAuth = useCallback(() => {
    authRequestIdRef.current += 1;
    if (authAbortRef.current) {
      authAbortRef.current.abort();
      authAbortRef.current = null;
    }
    setEloverblikLoading(false);
  }, []);

  const invalidateSync = useCallback(() => {
    syncRequestIdRef.current += 1;
    if (syncAbortRef.current) {
      syncAbortRef.current.abort();
      syncAbortRef.current = null;
      setEloverblikSyncing(false);
    }
  }, []);

  useEffect(() => {
    return () => {
      authRequestIdRef.current += 1;
      authAbortRef.current?.abort();
      authAbortRef.current = null;
      syncRequestIdRef.current += 1;
      syncAbortRef.current?.abort();
      syncAbortRef.current = null;
    };
  }, []);

  const fetchMeteringPointsWithToken = useCallback(
    async (accessToken: string, signal?: AbortSignal): Promise<EloverblikMeteringPoint[]> => {
      const res = await fetch("/api/eloverblik/metering-points", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accessToken }),
        signal,
      });
      if (!res.ok) {
        throw await readApiErrorDetail(res, "Kunne ikke hente målepunkter fra Eloverblik");
      }
      const data = (await res.json()) as { meteringPoints: EloverblikMeteringPoint[] };
      return data.meteringPoints ?? [];
    },
    [],
  );

  const didMountRestoreRef = useRef(false);
  useEffect(() => {
    if (didMountRestoreRef.current) return;
    didMountRestoreRef.current = true;
    const stored = readStoredSession();
    if (!stored) return;
    const requestId = ++authRequestIdRef.current;
    const controller = new AbortController();
    authAbortRef.current = controller;
    setEloverblikLoading(true);
    fetchMeteringPointsWithToken(stored.accessToken, controller.signal)
      .then((points) => {
        if (authRequestIdRef.current !== requestId) return;
        setEloverblikMeteringPoints(points);
        setEloverblikLoading(false);
        authAbortRef.current = null;
      })
      .catch((err: unknown) => {
        if (isAbortError(err) || authRequestIdRef.current !== requestId) return;
        if (isUnauthorizedError(err)) {
          writeStoredSession(null);
          setEloverblikSession(null);
        }
        setEloverblikLoading(false);
        authAbortRef.current = null;
      });
  }, [fetchMeteringPointsWithToken]);

  const expireEloverblikSession = useCallback(
    (message?: string) => {
      invalidateAuth();
      invalidateSync();
      writeStoredSession(null);
      setEloverblikSession(null);
      setEloverblikMeteringPoints([]);
      setEloverblikError(
        message ??
          "Din Eloverblik-session er udløbet. Indsæt din refresh-token igen for at fortsætte.",
      );
    },
    [invalidateAuth, invalidateSync],
  );

  const connectEloverblik = useCallback(
    async (refreshToken: string) => {
      const trimmed = refreshToken.trim();
      if (!trimmed) {
        setEloverblikError("Indtast din refresh-token fra Eloverblik først.");
        return;
      }
      authAbortRef.current?.abort();
      const controller = new AbortController();
      authAbortRef.current = controller;
      const requestId = ++authRequestIdRef.current;
      const isCurrent = () => authRequestIdRef.current === requestId;

      setEloverblikLoading(true);
      setEloverblikError(null);
      try {
        const tokenRes = await fetch("/api/eloverblik/token", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ refreshToken: trimmed }),
          signal: controller.signal,
        });
        if (!tokenRes.ok) {
          throw await readApiErrorDetail(
            tokenRes,
            "Kunne ikke logge ind med refresh-token hos Eloverblik",
          );
        }
        const tokenData = (await tokenRes.json()) as EloverblikTokenResponse;
        if (!isCurrent()) return;
        const session: EloverblikSession = {
          accessToken: tokenData.accessToken,
          expiresAtIso: tokenData.expiresAtIso,
        };
        const points = await fetchMeteringPointsWithToken(session.accessToken, controller.signal);
        if (!isCurrent()) return;
        writeStoredSession(session);
        setEloverblikSession(session);
        setEloverblikMeteringPoints(points);
        if (points.length === 0) {
          setEloverblikError(
            "Der blev ikke fundet nogen aktive elforbrugsmålepunkter på kontoen.",
          );
        }
      } catch (err: unknown) {
        if (isAbortError(err) || !isCurrent()) return;
        if (isUnauthorizedError(err)) {
          writeStoredSession(null);
          setEloverblikSession(null);
          setEloverblikMeteringPoints([]);
        }
        setEloverblikError(
          err instanceof Error ? err.message : "Uventet fejl ved forbindelse til Eloverblik.",
        );
      } finally {
        if (isCurrent()) {
          setEloverblikLoading(false);
          authAbortRef.current = null;
        }
      }
    },
    [fetchMeteringPointsWithToken],
  );

  const refreshEloverblikMeteringPoints = useCallback(async () => {
    if (!eloverblikSession) return;
    if (isSessionExpired(eloverblikSession)) {
      expireEloverblikSession();
      return;
    }
    authAbortRef.current?.abort();
    const controller = new AbortController();
    authAbortRef.current = controller;
    const requestId = ++authRequestIdRef.current;
    const isCurrent = () => authRequestIdRef.current === requestId;

    setEloverblikLoading(true);
    setEloverblikError(null);
    try {
      const points = await fetchMeteringPointsWithToken(
        eloverblikSession.accessToken,
        controller.signal,
      );
      if (!isCurrent()) return;
      setEloverblikMeteringPoints(points);
    } catch (err: unknown) {
      if (isAbortError(err) || !isCurrent()) return;
      if (isUnauthorizedError(err)) {
        expireEloverblikSession();
      } else {
        setEloverblikError(
          err instanceof Error ? err.message : "Kunne ikke opdatere målepunkter.",
        );
      }
    } finally {
      if (isCurrent()) {
        setEloverblikLoading(false);
        authAbortRef.current = null;
      }
    }
  }, [eloverblikSession, fetchMeteringPointsWithToken, expireEloverblikSession]);

  const meteringPointsRef = useRef(eloverblikMeteringPoints);
  useEffect(() => {
    meteringPointsRef.current = eloverblikMeteringPoints;
  }, [eloverblikMeteringPoints]);

  const onSyncedRef = useRef(onSynced);
  useEffect(() => {
    onSyncedRef.current = onSynced;
  }, [onSynced]);

  const syncMeteringPoint = useCallback(
    async (mpId: string, years: WindowYears): Promise<boolean> => {
      if (!eloverblikSession) {
        setEloverblikError("Forbind til Eloverblik først.");
        return false;
      }
      if (isSessionExpired(eloverblikSession)) {
        expireEloverblikSession();
        return false;
      }
      syncAbortRef.current?.abort();
      const controller = new AbortController();
      syncAbortRef.current = controller;
      const requestId = ++syncRequestIdRef.current;
      const isCurrent = () => syncRequestIdRef.current === requestId;

      setEloverblikSyncing(true);
      setEloverblikError(null);
      try {
        const result = await syncEloverblikMeteringPointFlow({
          accessToken: eloverblikSession.accessToken,
          mpId,
          years,
          todayIso: formatIsoDateLocalDk(new Date()),
          meteringPoints: meteringPointsRef.current,
          currentArea: priceAreaRef.current,
          signal: controller.signal,
        });
        if (!isCurrent()) return false;
        onSyncedRef.current(result, years);
        return true;
      } catch (err: unknown) {
        if (isAbortError(err) || !isCurrent()) return false;
        if (isUnauthorizedError(err)) {
          expireEloverblikSession();
        } else {
          setEloverblikError(
            err instanceof Error ? err.message : "Fejl under synkronisering med Eloverblik.",
          );
        }
        return false;
      } finally {
        if (isCurrent()) {
          setEloverblikSyncing(false);
          syncAbortRef.current = null;
        }
      }
    },
    [eloverblikSession, expireEloverblikSession, priceAreaRef],
  );

  const onSessionClearedRef = useRef(onSessionCleared);
  useEffect(() => {
    onSessionClearedRef.current = onSessionCleared;
  }, [onSessionCleared]);

  const clearEloverblikSession = useCallback(() => {
    invalidateAuth();
    invalidateSync();
    writeStoredSession(null);
    setEloverblikSession(null);
    setEloverblikMeteringPoints([]);
    setEloverblikError(null);
    onSessionClearedRef.current?.();
  }, [invalidateAuth, invalidateSync]);

  return {
    eloverblikSession,
    eloverblikMeteringPoints,
    eloverblikLoading,
    eloverblikSyncing,
    eloverblikError,
    connectEloverblik,
    refreshEloverblikMeteringPoints,
    syncMeteringPoint,
    clearEloverblikSession,
    invalidateSync,
  };
}
