import { useEffect, useRef, useState } from "react";
import { MAX_UPLOAD_BYTES } from "../lib/parsers/csv-xlsx.ts";
import {
  applyColumnMappingAsync,
  parseConsumptionBytesAsync,
} from "../lib/parsers/parse-async.ts";
import { fileTooLargeMessage } from "../lib/parsers/parse-shared.ts";
import type { ColumnMapping, ConsumptionDataset, PriceArea } from "../types/domain.ts";
import type { PendingMappingState } from "./UploadSourceTab.tsx";

export interface RetainedUploadSource {
  bytes: Uint8Array;
  filename: string;
  delimiter?: string;
  mapping?: ColumnMapping;
  selectedMeteringPointId: string;
}

export function useConsumptionFileUpload(params: {
  priceArea: PriceArea;
  customDataset: ConsumptionDataset | null;
  onUploadedDataset: (dataset: ConsumptionDataset) => void;
  onAutoCollapse: () => void;
}) {
  const { priceArea, customDataset, onUploadedDataset, onAutoCollapse } = params;
  const [dragOver, setDragOver] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [pendingMapping, setPendingMapping] = useState<PendingMappingState | null>(null);
  const [uploadedSource, setUploadedSource] = useState<RetainedUploadSource | null>(null);
  const parseSeqRef = useRef<number>(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!customDataset || customDataset.source !== "upload") {
      setUploadedSource(null);
    }
  }, [customDataset]);

  const invalidatePendingParse = () => {
    parseSeqRef.current += 1;
    setParsing(false);
  };

  const resetUploadUi = () => {
    invalidatePendingParse();
    setPendingMapping(null);
    setUploadError(null);
    setUploadedSource(null);
  };

  const handleFile = async (file: File) => {
    const seq = ++parseSeqRef.current;
    setParsing(true);
    setUploadError(null);
    setPendingMapping(null);
    try {
      if (file.size > MAX_UPLOAD_BYTES) {
        if (parseSeqRef.current === seq) setUploadError(fileTooLargeMessage(file.size));
        return;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const filename = file.name || "forbrug.csv";
      const result = await parseConsumptionBytesAsync(bytes, filename, priceArea);
      if (parseSeqRef.current !== seq) return;

      if (result.ok) {
        setUploadedSource({
          bytes,
          filename,
          selectedMeteringPointId: result.dataset.meteringPointId ?? "",
        });
        onUploadedDataset(result.dataset);
        onAutoCollapse();
      } else if (result.needsMapping) {
        const s = result.suggestedMapping;
        setPendingMapping({
          filename: result.filename,
          delimiter: result.delimiter,
          headers: result.headers,
          previewRows: result.previewRows,
          reason: result.reason,
          bytes,
          mapping: {
            dateCol: s.dateCol ?? 0,
            timeCol: s.timeCol,
            valueCol: s.valueCol ?? Math.min(1, Math.max(0, result.headers.length - 1)),
            endDateCol: s.endDateCol,
            unit: s.unit ?? "kwh",
            timezone: s.timezone ?? "dk",
            isEndInterval: s.isEndInterval,
            productionCol: s.productionCol,
            typeCol: s.typeCol,
            unitCol: s.unitCol,
            meteringPointCol: s.meteringPointCol,
            meteringPointId: s.meteringPointId,
          },
        });
      } else {
        setUploadError(result.error);
      }
    } catch (err: unknown) {
      if (parseSeqRef.current !== seq) return;
      setUploadError(
        err instanceof Error
          ? `Kunne ikke læse filen: ${err.message}`
          : "Ukendt fejl ved indlæsning af filen.",
      );
    } finally {
      if (parseSeqRef.current === seq) setParsing(false);
    }
  };

  const handleApplyMapping = async () => {
    if (!pendingMapping) return;
    const seq = ++parseSeqRef.current;
    const currentMapping = pendingMapping;
    setParsing(true);
    setUploadError(null);
    try {
      const result = await applyColumnMappingAsync({
        bytes: currentMapping.bytes,
        filename: currentMapping.filename,
        delimiter: currentMapping.delimiter,
        mapping: currentMapping.mapping,
        priceArea,
        meteringPointId: currentMapping.mapping.meteringPointId,
      });
      if (parseSeqRef.current !== seq) return;
      if (result.ok) {
        setUploadedSource({
          bytes: currentMapping.bytes,
          filename: currentMapping.filename,
          delimiter: currentMapping.delimiter,
          mapping: currentMapping.mapping,
          selectedMeteringPointId:
            currentMapping.mapping.meteringPointId ?? result.dataset.meteringPointId ?? "",
        });
        onUploadedDataset(result.dataset);
        setPendingMapping(null);
        onAutoCollapse();
      } else {
        setUploadError(result.needsMapping ? result.reason : result.error);
      }
    } catch (err: unknown) {
      if (parseSeqRef.current !== seq) return;
      setUploadError(
        err instanceof Error
          ? `Kunne ikke læse filen: ${err.message}`
          : "Ukendt fejl ved indlæsning af filen.",
      );
    } finally {
      if (parseSeqRef.current === seq) setParsing(false);
    }
  };

  const handleSwitchUploadMeteringPoint = async (nextMpId: string) => {
    if (!uploadedSource) return;
    const seq = ++parseSeqRef.current;
    const src = uploadedSource;
    setParsing(true);
    setUploadError(null);
    try {
      const result =
        src.mapping && src.delimiter
          ? await applyColumnMappingAsync({
              bytes: src.bytes,
              filename: src.filename,
              delimiter: src.delimiter,
              mapping: { ...src.mapping, meteringPointId: nextMpId || undefined },
              priceArea,
              meteringPointId: nextMpId || undefined,
            })
          : await parseConsumptionBytesAsync(
              src.bytes,
              src.filename,
              priceArea,
              nextMpId ? { meteringPointId: nextMpId } : undefined,
            );
      if (parseSeqRef.current !== seq) return;
      if (result.ok) {
        setUploadedSource({ ...src, selectedMeteringPointId: nextMpId });
        onUploadedDataset(result.dataset);
      } else {
        setUploadError(result.needsMapping ? result.reason : result.error);
      }
    } catch (err: unknown) {
      if (parseSeqRef.current !== seq) return;
      setUploadError(
        err instanceof Error
          ? `Kunne ikke skifte målepunkt: ${err.message}`
          : "Ukendt fejl ved skift af målepunkt.",
      );
    } finally {
      if (parseSeqRef.current === seq) setParsing(false);
    }
  };

  return {
    dragOver,
    setDragOver,
    parsing,
    uploadError,
    pendingMapping,
    setPendingMapping,
    uploadedSource,
    fileInputRef,
    invalidatePendingParse,
    resetUploadUi,
    handleFile,
    handleApplyMapping,
    handleSwitchUploadMeteringPoint,
  };
}
