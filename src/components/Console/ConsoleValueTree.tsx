import React, { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { SerializedValue } from '../../services/consoleBridge';

/**
 * DevTools-style structural value renderer with light & dark mode contrast.
 */

interface ConsoleValueTreeProps {
  value: SerializedValue;
  depth?: number;
  label?: string;
  /** When true, top-level plain strings render cleanly without wrapping quotes (matching DevTools console.log). */
  unquotedString?: boolean;
}

const Primitive: React.FC<{ value: SerializedValue; unquotedString?: boolean }> = ({
  value,
  unquotedString = false,
}) => {
  switch (value.kind) {
    case 'string':
      if (unquotedString) {
        return (
          <span className="text-content-primary whitespace-pre-wrap">
            {value.value}
            {value.truncated && <span className="text-content-muted">… (truncated)</span>}
          </span>
        );
      }
      return (
        <span className="text-amber">
          &quot;{value.value}
          {value.truncated && <span className="text-content-muted">… (truncated)</span>}&quot;
        </span>
      );
    case 'number':
      return <span className="text-teal tabular-nums">{value.value}</span>;
    case 'bigint':
      return <span className="text-teal tabular-nums">{value.value}n</span>;
    case 'boolean':
      return <span className="text-accent font-medium">{String(value.value)}</span>;
    case 'null':
      return <span className="text-content-muted italic">null</span>;
    case 'undefined':
      return <span className="text-content-muted italic">undefined</span>;
    case 'symbol':
      return <span className="text-success">{value.value}</span>;
    case 'function':
      return (
        <span className="text-teal italic">
          {value.isClass ? 'class' : 'ƒ'} {value.name}
          {value.isClass ? '' : '()'}
        </span>
      );
    case 'date':
      return <span className="text-teal">{value.value}</span>;
    case 'regexp':
      return <span className="text-danger">{value.value}</span>;
    case 'node':
      return <span className="text-amber">{value.preview}</span>;
    case 'circular':
      return <span className="text-content-muted italic">[Circular]</span>;
    case 'max-depth':
      return <span className="text-content-muted italic">{value.preview} …</span>;
    case 'unserializable':
      return <span className="text-content-muted italic">[{value.preview}]</span>;
    case 'error':
      return (
        <span className="text-danger font-medium">
          {value.name}: {value.message}
        </span>
      );
    default:
      return null;
  }
};

const isExpandable = (
  value: SerializedValue,
): value is Extract<SerializedValue, { kind: 'array' | 'object' | 'collection' }> =>
  value.kind === 'array' || value.kind === 'object' || value.kind === 'collection';

const summaryOf = (value: SerializedValue): string => {
  switch (value.kind) {
    case 'array':
      return `Array(${value.length})`;
    case 'collection':
      return `${value.ctor}(${value.size})`;
    case 'object': {
      const keys = value.entries.slice(0, 3).map((entry) => entry.key);
      const suffix = value.entries.length > 3 || value.truncated ? ', …' : '';
      const prefix = value.ctor && value.ctor !== 'Object' ? `${value.ctor} ` : '';
      return `${prefix}{${keys.length ? ` ${keys.join(', ')}${suffix} ` : ''}}`;
    }
    default:
      return '';
  }
};

const ConsoleValueTree: React.FC<ConsoleValueTreeProps> = ({
  value,
  depth = 0,
  label,
  unquotedString = false,
}) => {
  const [isOpen, setIsOpen] = useState(false);

  if (!isExpandable(value)) {
    return (
      <span>
        {label !== undefined && <span className="text-content-secondary">{label}: </span>}
        <Primitive value={value} unquotedString={unquotedString && depth === 0 && label === undefined} />
      </span>
    );
  }

  const { entries, truncated } = value;

  return (
    <span className="inline-block align-top">
      <button
        type="button"
        onClick={() => setIsOpen((open) => !open)}
        className="inline-flex items-start gap-0.5 text-left hover:bg-product-hover rounded px-0.5 -mx-0.5 text-content-primary"
        aria-expanded={isOpen}
        title={isOpen ? 'Collapse' : 'Expand'}
      >
        {isOpen ? (
          <ChevronDown className="w-3 h-3 mt-[3px] flex-shrink-0 text-content-muted" />
        ) : (
          <ChevronRight className="w-3 h-3 mt-[3px] flex-shrink-0 text-content-muted" />
        )}
        {label !== undefined && <span className="text-content-secondary">{label}: </span>}
        <span className="text-content-secondary">{summaryOf(value)}</span>
      </button>

      {isOpen && (
        <div className="ml-4 border-l border-stroke-dark pl-2 mt-0.5 space-y-0.5">
          {entries.map((entry) => (
            <div key={entry.key} className="leading-relaxed">
              <ConsoleValueTree value={entry.value} depth={depth + 1} label={entry.key} />
            </div>
          ))}
          {truncated && (
            <div className="text-content-muted italic text-xs">
              … more entries not captured (limit reached)
            </div>
          )}
        </div>
      )}
    </span>
  );
};

export default ConsoleValueTree;
