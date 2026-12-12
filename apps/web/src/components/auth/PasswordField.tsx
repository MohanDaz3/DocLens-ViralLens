"use client";

import { useState } from "react";

export function PasswordField({
  label,
  name,
  autoComplete,
  value,
  onChange,
  className,
  required = false,
  invalid = false,
  describedBy,
  error,
}: {
  label: string;
  name: string;
  autoComplete: string;
  value: string;
  onChange: (value: string) => void;
  className: string;
  required?: boolean;
  invalid?: boolean;
  describedBy?: string;
  error?: string;
}) {
  const [visible, setVisible] = useState(false);
  const errorId = describedBy ?? `${name}-error`;
  const fieldId = `${name}-field`;

  return (
    <div className="flex flex-col gap-2 text-sm font-medium">
      <label htmlFor={fieldId}>{label}</label>
      <span className="relative block">
        <input
          id={fieldId}
          type={visible ? "text" : "password"}
          name={name}
          autoComplete={autoComplete}
          required={required}
          value={value}
          aria-invalid={invalid}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => onChange(event.target.value)}
          className={`${className} pr-11`}
        />
        <button
          type="button"
          aria-pressed={visible}
          aria-label={visible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          onClick={() => setVisible((current) => !current)}
          className="absolute top-1/2 right-1.5 flex h-8 w-8 -translate-y-1/2 items-center justify-center text-muted hover:text-ink"
        >
          <EyeIcon hidden={!visible} />
        </button>
      </span>
      {error ? (
        <span id={errorId} className="text-sm font-normal text-red-800">
          {error}
        </span>
      ) : null}
    </div>
  );
}

function EyeIcon({ hidden }: { hidden: boolean }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="h-5 w-5">
      <path
        d="M2.5 12S6 6.5 12 6.5 21.5 12 21.5 12 18 17.5 12 17.5 2.5 12 2.5 12Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="12" r="2.4" fill="none" stroke="currentColor" strokeWidth="1.8" />
      {hidden ? null : (
        <path d="M5 5l14 14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      )}
    </svg>
  );
}
