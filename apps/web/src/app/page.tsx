const steps = [
  { label: "Upload", detail: "Bring in the documents you already trust." },
  { label: "Ask", detail: "Question them in plain language." },
  { label: "Cite", detail: "Read the answer with the source beside it." },
];

export default function Home() {
  return (
    <div className="flex flex-1 flex-col">
      <header className="border-b border-foreground/10">
        <div className="mx-auto flex h-16 w-full max-w-5xl items-center justify-between px-6">
          <span className="text-sm font-semibold tracking-tight">DocuLens</span>
          <span className="text-xs tracking-wide text-muted uppercase">
            Document intelligence
          </span>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col justify-center px-6 py-24">
        <h1 className="max-w-2xl text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
          Answers from your documents, with the source attached.
        </h1>
        <p className="mt-6 max-w-xl text-lg leading-8 text-muted">
          Upload your documents, ask questions in plain language, and get
          accurate answers backed by your sources.
        </p>

        <ol className="mt-14 grid gap-8 border-t border-foreground/10 pt-8 sm:grid-cols-3">
          {steps.map((step, index) => (
            <li key={step.label}>
              <p className="text-xs font-medium tracking-wide text-accent">
                0{index + 1}
              </p>
              <h2 className="mt-2 text-base font-semibold">{step.label}</h2>
              <p className="mt-1 text-sm leading-6 text-muted">{step.detail}</p>
            </li>
          ))}
        </ol>
      </main>
    </div>
  );
}
