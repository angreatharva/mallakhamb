import { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { Spinner } from '@/components/ui';

/**
 * Draws one page of a PDF onto a canvas at the width of its box, and tells the
 * parent the scale (CSS px per PDF point) so overlays can be placed in PDF
 * coordinates. pdf.js is loaded only when a page is drawn (template editor and
 * sample preview), never on the public pages.
 */

let pdfjsPromise = null;
export function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = Promise.all([
      import('pdfjs-dist'),
      import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    ]).then(([lib, worker]) => {
      lib.GlobalWorkerOptions.workerSrc = worker.default;
      return lib;
    });
  }
  return pdfjsPromise;
}

/** Open a document once per `data` (ArrayBuffer / Uint8Array). */
export function usePdfDocument(data) {
  const [doc, setDoc] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (!data) { setDoc(null); setError(null); return undefined; }
    let cancelled = false;
    let task = null;
    setDoc(null);
    setError(null);
    loadPdfjs().then((lib) => {
      if (cancelled) return;
      task = lib.getDocument({ data: new Uint8Array(data.slice ? data.slice(0) : data) });
      task.promise.then((d) => { if (!cancelled) setDoc(d); }).catch((e) => { if (!cancelled) setError(e.message || 'Could not read the PDF'); });
    }).catch((e) => { if (!cancelled) setError(e.message || 'Could not load the PDF reader'); });
    return () => { cancelled = true; task?.destroy?.(); };
  }, [data]);
  return { doc, error };
}

export default function PdfPage({ doc, pageNumber = 1, onScale = null, className = '', children = null, label = 'Certificate page' }) {
  const boxRef = useRef(null);
  const canvasRef = useRef(null);
  const [size, setSize] = useState(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    ro.observe(el);
    setWidth(Math.floor(el.clientWidth));
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!doc || !width) return undefined;
    let cancelled = false;
    let renderTask = null;
    doc.getPage(pageNumber).then((page) => {
      if (cancelled) return;
      const base = page.getViewport({ scale: 1 });
      const scale = width / base.width;
      const ratio = window.devicePixelRatio || 1;
      const viewport = page.getViewport({ scale: scale * ratio });
      const canvas = canvasRef.current;
      if (!canvas) return;
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.width = `${Math.floor(base.width * scale)}px`;
      canvas.style.height = `${Math.floor(base.height * scale)}px`;
      setSize({ width: base.width, height: base.height, scale });
      onScale?.(scale, { width: base.width, height: base.height });
      renderTask = page.render({ canvasContext: canvas.getContext('2d'), viewport });
      renderTask.promise.catch(() => {});
    });
    return () => { cancelled = true; renderTask?.cancel?.(); };
  }, [doc, pageNumber, width]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div ref={boxRef} className={`relative w-full ${className}`}>
      {!size && <div className="py-10"><Spinner label="Drawing the page" /></div>}
      <canvas ref={canvasRef} role="img" aria-label={label} className="block shadow-md" />
      {size && children?.(size)}
    </div>
  );
}

PdfPage.propTypes = {
  doc: PropTypes.object,
  pageNumber: PropTypes.number,
  onScale: PropTypes.func,
  className: PropTypes.string,
  children: PropTypes.func,
  label: PropTypes.string,
};
