declare module 'pdfjs-dist/build/pdf.worker.min.mjs' {
  export const WorkerMessageHandler: {
    setup: (...args: unknown[]) => void;
  };
}
