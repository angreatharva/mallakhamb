import { useId } from 'react';
import { alpha } from '@/styles/tokens';

/*
 * The field wrappers below once drew a visible <label> that was never
 * tied to its control, so a screen reader announced every field on this screen
 * as an unnamed "edit text" / "combo box". One generated id links each pair;
 * an explicit `id` from the caller still wins.
 */
const useFieldId = (id) => {
  const autoId = useId();
  return id ?? autoId;
};

export const DarkInput = ({ label, required, error, hint, id, ...props }) => {
  const inputId = useFieldId(id);
  return (
  <div>
    {label && (
      <label htmlFor={inputId} className="block type-tag mb-1.5 text-accent-fg">
        {label}{required && <span className="text-danger-fg"> *</span>}
      </label>
    )}
    <input
      id={inputId}
      className="w-full rounded-xl text-base mouse:text-sm text-ink placeholder-ink/30 min-h-[44px] transition-all duration-200"
      style={{ background: 'rgb(var(--ink) / 0.04)', border: `1px solid ${error ? alpha('rgb(var(--danger-fg))', 0x60) : 'var(--line-strong)'}`, padding: '0.625rem 0.875rem' }}
      onFocus={(e) => { e.target.style.borderColor = `${alpha('rgb(var(--accent))', 0x50)}`; e.target.style.boxShadow = `0 0 0 3px ${alpha('rgb(var(--accent))', 0x12)}`; }}
      onBlur={(e) => { e.target.style.borderColor = error ? alpha('rgb(var(--danger-fg))', 0x60) : 'var(--line-strong)'; e.target.style.boxShadow = 'none'; }}
      {...props}
    />
    {hint && <p className="text-xs mt-1 text-fg-muted">{hint}</p>}
    {error && <p className="text-xs mt-1 text-danger-fg">{error}</p>}
  </div>
  );
};

export const DarkTextarea = ({ label, required, id, ...props }) => {
  const textareaId = useFieldId(id);
  return (
  <div>
    {label && (
      <label htmlFor={textareaId} className="block type-tag mb-1.5 text-accent-fg">
        {label}{required && <span className="text-danger-fg"> *</span>}
      </label>
    )}
    <textarea
      id={textareaId}
      className="w-full rounded-xl text-base mouse:text-sm text-ink placeholder-ink/30 transition-all duration-200 resize-none"
      style={{ background: 'rgb(var(--ink) / 0.04)', border: `1px solid var(--line-strong)`, padding: '0.625rem 0.875rem' }}
      onFocus={(e) => { e.target.style.borderColor = `${alpha('rgb(var(--accent))', 0x50)}`; e.target.style.boxShadow = `0 0 0 3px ${alpha('rgb(var(--accent))', 0x12)}`; }}
      onBlur={(e) => { e.target.style.borderColor = 'var(--line-strong)'; e.target.style.boxShadow = 'none'; }}
      {...props}
    />
  </div>
  );
};
