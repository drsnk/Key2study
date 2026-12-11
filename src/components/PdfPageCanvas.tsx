import React, { useCallback, useEffect, useRef, useState } from 'react';
import { PdfDocumentProxy, PdfRenderTask } from '../lib/pdfjs';
import { suppressRasterWatermarksOnCanvas } from '../lib/watermarkRemover';
import {
  AnnotationStroke,
  AnnotationTool,
  QuestionAnchor,
  SelectionRole,
  StrokePoint,
} from '../types';

interface PdfPageCanvasProps {
  pdfDoc: PdfDocumentProxy;
  pageNumber: number;
  width: number;
  height: number;
  scale: number;
  shouldRender: boolean;
  questionsOnPage: QuestionAnchor[];
  activeQuestionKey: string | null;
  flashHighlight: { page: number; qNo: string; nonce: number } | null;
  strokes: AnnotationStroke[];
  tool: AnnotationTool;
  penColor: string;
  highlighterColor: string;
  pencilInstantInk: boolean;
  suppressRasterWatermarks?: boolean;
  selectionRole?: SelectionRole | null;
  onSelectQuestion: (anchor: QuestionAnchor) => void;
  onUpdateStrokes: (pageNumber: number, nextStrokes: AnnotationStroke[]) => void;
  onPageDimensions?: (pageNumber: number, naturalWidth: number, naturalHeight: number) => void;
  onRegionSelected?: (
    pageNumber: number,
    box: { x0: number; y0: number; x1: number; y1: number }
  ) => void;
}

function drawStrokesOnContext(
  ctx: CanvasRenderingContext2D,
  strokes: AnnotationStroke[],
  width: number,
  height: number,
  scale: number
) {
  ctx.clearRect(0, 0, width, height);
  for (const stroke of strokes) {
    if (stroke.points.length === 0) continue;
    ctx.save();
    ctx.lineCap = stroke.tool === 'highlighter' ? 'butt' : 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = stroke.color;

    if (stroke.tool === 'highlighter') {
      ctx.globalAlpha = 0.34;
      ctx.globalCompositeOperation = 'multiply';
    } else {
      ctx.globalAlpha = 0.92;
      ctx.globalCompositeOperation = 'source-over';
    }

    const pts = stroke.points;
    if (pts.length === 1) {
      const p = pts[0];
      ctx.fillStyle = stroke.color;
      ctx.beginPath();
      const r = (stroke.width * scale * (0.6 + p.pressure * 0.6)) / 2;
      ctx.arc(p.x * width, p.y * height, Math.max(1, r), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      continue;
    }

    if (stroke.tool === 'highlighter') {
      ctx.lineWidth = stroke.width * scale;
      ctx.beginPath();
      ctx.moveTo(pts[0].x * width, pts[0].y * height);
      for (let i = 1; i < pts.length; i++) {
        ctx.lineTo(pts[i].x * width, pts[i].y * height);
      }
      ctx.stroke();
    } else {
      // Pressure-aware variable-width pen rendering (Apple Pencil & touch)
      for (let i = 1; i < pts.length; i++) {
        const p0 = pts[i - 1];
        const p1 = pts[i];
        const avgPressure = (p0.pressure + p1.pressure) / 2;
        ctx.lineWidth = Math.max(1, stroke.width * scale * (0.55 + avgPressure * 0.75));
        ctx.beginPath();
        ctx.moveTo(p0.x * width, p0.y * height);
        ctx.lineTo(p1.x * width, p1.y * height);
        ctx.stroke();
      }
    }
    ctx.restore();
  }
}

function pointNearStroke(
  nx: number,
  ny: number,
  stroke: AnnotationStroke,
  thresholdNorm: number
): boolean {
  for (const pt of stroke.points) {
    const dx = pt.x - nx;
    const dy = pt.y - ny;
    if (dx * dx + dy * dy <= thresholdNorm * thresholdNorm) {
      return true;
    }
  }
  return false;
}

export const PdfPageCanvas: React.FC<PdfPageCanvasProps> = React.memo(
  ({
    pdfDoc,
    pageNumber,
    width,
    height,
    scale,
    shouldRender,
    questionsOnPage,
    activeQuestionKey,
    flashHighlight,
    strokes,
    tool,
    penColor,
    highlighterColor,
    pencilInstantInk,
    suppressRasterWatermarks = false,
    selectionRole = null,
    onSelectQuestion,
    onUpdateStrokes,
    onPageDimensions,
    onRegionSelected,
  }) => {
    const pdfCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const inkCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const renderTaskRef = useRef<PdfRenderTask | null>(null);
    const activeStrokeRef = useRef<AnnotationStroke | null>(null);
    const activePointerIdRef = useRef<number | null>(null);
    const strokesRef = useRef<AnnotationStroke[]>(strokes);
    strokesRef.current = strokes;

    // Temporary drag rectangle while user selects a PDF section role (Contents, Title, Answer Key, Explanation)
    const [dragRect, setDragRect] = useState<{
      x0: number;
      y0: number;
      x1: number;
      y1: number;
    } | null>(null);
    const dragPointerIdRef = useRef<number | null>(null);

    // Virtualized PDF.js Canvas Rendering: only renders when within visible ± 1 buffer page
    useEffect(() => {
      if (!shouldRender) {
        if (renderTaskRef.current) {
          try {
            renderTaskRef.current.cancel();
          } catch {
            // ignore cancellation errors
          }
          renderTaskRef.current = null;
        }
        const c = pdfCanvasRef.current;
        if (c) {
          c.width = 0;
          c.height = 0;
        }
        return;
      }

      let cancelled = false;

      const render = async () => {
        try {
          const page = await pdfDoc.getPage(pageNumber);
          if (cancelled) return;

          const canvas = pdfCanvasRef.current;
          if (!canvas) return;
          const ctx = canvas.getContext('2d', { alpha: false });
          if (!ctx) return;

          // Report exact natural dimensions in case pages mix portrait/landscape orientations
          const baseViewport = page.getViewport({ scale: 1.0 });
          onPageDimensions?.(pageNumber, baseViewport.width, baseViewport.height);

          // Cap DPR at 2 to stay safely within iPadOS Safari canvas RAM limits
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          const viewport = page.getViewport({ scale });

          canvas.width = Math.floor(viewport.width * dpr);
          canvas.height = Math.floor(viewport.height * dpr);
          canvas.style.width = `${Math.floor(viewport.width)}px`;
          canvas.style.height = `${Math.floor(viewport.height)}px`;

          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);

          const task = page.render({
            canvasContext: ctx,
            viewport,
            transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
          });
          renderTaskRef.current = task;
          await task.promise;
          if (!cancelled && suppressRasterWatermarks) {
            suppressRasterWatermarksOnCanvas(canvas);
          }
          if (renderTaskRef.current === task) {
            renderTaskRef.current = null;
          }
        } catch (err) {
          // Ignore RenderingCancelledException on fast scrolls
          const msg = err instanceof Error ? err.message : String(err);
          if (!msg.toLowerCase().includes('cancel')) {
            console.warn(`Page ${pageNumber} render error:`, err);
          }
        }
      };

      render();

      return () => {
        cancelled = true;
        if (renderTaskRef.current) {
          try {
            renderTaskRef.current.cancel();
          } catch {
            // ignore
          }
          renderTaskRef.current = null;
        }
        const c = pdfCanvasRef.current;
        if (c) {
          c.width = 0;
          c.height = 0;
        }
      };
    }, [pdfDoc, pageNumber, scale, shouldRender, suppressRasterWatermarks]);

    // Redraw annotation strokes whenever strokes or dimensions change
    const redrawInk = useCallback(
      (extraStroke?: AnnotationStroke | null) => {
        const canvas = inkCanvasRef.current;
        if (!canvas || !shouldRender) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const targetW = Math.max(1, Math.floor(width * dpr));
        const targetH = Math.max(1, Math.floor(height * dpr));
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.save();
        ctx.scale(dpr, dpr);
        const list = extraStroke ? [...strokesRef.current, extraStroke] : strokesRef.current;
        drawStrokesOnContext(ctx, list, width, height, scale);
        ctx.restore();
      },
      [shouldRender, width, height, scale]
    );

    useEffect(() => {
      redrawInk(activeStrokeRef.current);
    }, [strokes, redrawInk]);

    // Pointer Events for Apple Pencil, Touch, and Mouse Annotation
    const getEffectiveTool = (e: React.PointerEvent<HTMLCanvasElement>): AnnotationTool => {
      if (tool !== 'pan') return tool;
      // Seamless iPadOS Apple Pencil instant ink while fingers continue scrolling
      if (pencilInstantInk && e.pointerType === 'pen') {
        return 'pen';
      }
      return 'pan';
    };

    const getNormalizedPoint = (e: React.PointerEvent<HTMLCanvasElement>): StrokePoint => {
      const rect = e.currentTarget.getBoundingClientRect();
      const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
      const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / Math.max(1, rect.height)));
      const pressure = e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : 0.5;
      return { x, y, pressure };
    };

    const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
      const effectiveTool = getEffectiveTool(e);
      if (effectiveTool === 'pan') return;
      if (e.button !== 0 && e.pointerType === 'mouse') return;

      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      activePointerIdRef.current = e.pointerId;

      const pt = getNormalizedPoint(e);

      if (effectiveTool === 'eraser') {
        const filtered = strokesRef.current.filter((s) => !pointNearStroke(pt.x, pt.y, s, 0.025));
        if (filtered.length !== strokesRef.current.length) {
          onUpdateStrokes(pageNumber, filtered);
        }
        return;
      }

      const newStroke: AnnotationStroke = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        tool: effectiveTool,
        color: effectiveTool === 'highlighter' ? highlighterColor : penColor,
        width: effectiveTool === 'highlighter' ? 16 : 2.4,
        points: [pt],
      };
      activeStrokeRef.current = newStroke;
      redrawInk(newStroke);
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (activePointerIdRef.current !== e.pointerId) return;
      const effectiveTool = getEffectiveTool(e);
      if (effectiveTool === 'pan') return;

      e.preventDefault();
      const pt = getNormalizedPoint(e);

      if (effectiveTool === 'eraser') {
        const filtered = strokesRef.current.filter((s) => !pointNearStroke(pt.x, pt.y, s, 0.025));
        if (filtered.length !== strokesRef.current.length) {
          onUpdateStrokes(pageNumber, filtered);
        }
        return;
      }

      const curr = activeStrokeRef.current;
      if (!curr) return;
      const last = curr.points[curr.points.length - 1];
      const dist = Math.hypot(pt.x - last.x, pt.y - last.y);
      if (dist < 0.0025) return; // Decimate redundant micro-points for compact IndexedDB storage

      curr.points.push(pt);
      redrawInk(curr);
    };

    const finishPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (activePointerIdRef.current !== e.pointerId) return;
      activePointerIdRef.current = null;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }

      const curr = activeStrokeRef.current;
      if (curr) {
        activeStrokeRef.current = null;
        onUpdateStrokes(pageNumber, [...strokesRef.current, curr]);
      }
    };

    const isInkInteractive = tool !== 'pan';

    return (
      <div
        data-page-number={pageNumber}
        className="relative mx-auto mb-4 bg-[var(--bg-pdf-page)] border border-[var(--border-subtle)] select-none shrink-0"
        style={{
          width: `${Math.floor(width)}px`,
          height: `${Math.floor(height)}px`,
        }}
      >
        {shouldRender ? (
          <>
            {/* Rendered PDF Page Canvas */}
            <canvas
              ref={pdfCanvasRef}
              className="pdf-page-canvas block w-full h-full pointer-events-none"
            />

            {/* Annotation Ink & Highlighter Overlay Canvas */}
            <canvas
              ref={inkCanvasRef}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={finishPointer}
              onPointerCancel={finishPointer}
              className={`absolute inset-0 w-full h-full z-10 ${
                isInkInteractive
                  ? tool === 'eraser'
                    ? 'cursor-cell touch-none'
                    : 'cursor-crosshair touch-none'
                  : pencilInstantInk
                  ? 'touch-auto'
                  : 'pointer-events-none'
              }`}
            />

            {/* Interactive Question Boundary Hitboxes & Highlight Flashes */}
            {questionsOnPage.map((q) => {
              const qKey = `${pageNumber}:${q.qNo}`;
              const isFlashing =
                flashHighlight?.page === pageNumber && flashHighlight.qNo === q.qNo;
              const isActive = activeQuestionKey === qKey;
              const topPx = Math.max(0, q.yNorm * height);
              const heightPx = Math.max(36, q.heightNorm * height);

              return (
                <React.Fragment key={qKey}>
                  {/* Flashing crisp highlight border around question block */}
                  {isFlashing && (
                    <div
                      key={`flash-${flashHighlight.nonce}`}
                      className="absolute left-2 right-2 z-20 pointer-events-none border-2 border-[var(--highlight-border)] bg-[var(--highlight-flash)] animate-question-flash"
                      style={{
                        top: `${topPx}px`,
                        height: `${Math.min(height - topPx - 4, heightPx)}px`,
                      }}
                    />
                  )}

                  {/* Clickable left-margin question tag to jump to Answer Key row */}
                  {tool === 'pan' && !selectionRole && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectQuestion(q);
                      }}
                      title={`Highlight Q.${q.qNo} in Answer Key`}
                      style={{ top: `${topPx}px` }}
                      className={`absolute left-0 z-20 min-w-[34px] min-h-[28px] px-1.5 py-0.5 text-[11px] font-mono-tabular font-semibold border transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-[var(--accent)]'
                          : 'bg-[var(--bg-canvas)] text-[var(--text-primary)] border-[var(--border-strong)]/75 hover:border-[var(--accent)] hover:text-[var(--accent)]'
                      }`}
                    >
                      Q{q.qNo}
                    </button>
                  )}
                </React.Fragment>
              );
            })}

            {/* Non-intrusive PDF Region Selection Layer (mounted ONLY while picking TOC / Title / Answer Key / Explanation) */}
            {selectionRole && (
              <div
                onPointerDown={(e) => {
                  if (e.button !== 0 && e.pointerType === 'mouse') return;
                  e.preventDefault();
                  e.stopPropagation();
                  e.currentTarget.setPointerCapture(e.pointerId);
                  dragPointerIdRef.current = e.pointerId;
                  const rect = e.currentTarget.getBoundingClientRect();
                  const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
                  const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / Math.max(1, rect.height)));
                  setDragRect({ x0: x, y0: y, x1: x, y1: y });
                }}
                onPointerMove={(e) => {
                  if (dragPointerIdRef.current !== e.pointerId) return;
                  e.preventDefault();
                  const rect = e.currentTarget.getBoundingClientRect();
                  const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
                  const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / Math.max(1, rect.height)));
                  setDragRect((prev) => (prev ? { ...prev, x1: x, y1: y } : null));
                }}
                onPointerUp={(e) => {
                  if (dragPointerIdRef.current !== e.pointerId) return;
                  dragPointerIdRef.current = null;
                  try {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  } catch {
                    // ignore
                  }
                  const rect = e.currentTarget.getBoundingClientRect();
                  const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
                  const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / Math.max(1, rect.height)));
                  setDragRect((prev) => {
                    if (prev) {
                      onRegionSelected?.(pageNumber, {
                        x0: prev.x0,
                        y0: prev.y0,
                        x1: x,
                        y1: y,
                      });
                    }
                    return null;
                  });
                }}
                onPointerCancel={() => {
                  dragPointerIdRef.current = null;
                  setDragRect(null);
                }}
                className="absolute inset-0 z-30 cursor-crosshair touch-none"
              >
                {dragRect && (
                  <div
                    className="absolute border-2 border-[var(--accent)] bg-[var(--highlight-flash)] pointer-events-none"
                    style={{
                      left: `${Math.min(dragRect.x0, dragRect.x1) * 100}%`,
                      top: `${Math.min(dragRect.y0, dragRect.y1) * 100}%`,
                      width: `${Math.max(0.5, Math.abs(dragRect.x1 - dragRect.x0) * 100)}%`,
                      height: `${Math.max(0.5, Math.abs(dragRect.y1 - dragRect.y0) * 100)}%`,
                    }}
                  />
                )}
              </div>
            )}
          </>
        ) : (
          /* Off-screen lightweight placeholder while canvas is destroyed to conserve iPadOS RAM */
          <div className="w-full h-full flex items-center justify-center bg-[var(--bg-surface)] text-xs font-mono-tabular text-[var(--text-muted)]">
            Page {pageNumber}
          </div>
        )}
      </div>
    );
  }
);

PdfPageCanvas.displayName = 'PdfPageCanvas';
