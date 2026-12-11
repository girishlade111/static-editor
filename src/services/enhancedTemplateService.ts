import { createProjectOfType } from '../types/files';

export interface CodeTemplate {
  id: string;
  name: string;
  description: string;
  category: TemplateCategory | 'plain' | 'react' | 'vue' | 'nextjs';
  subcategory?: string;
  tags: string[];
  difficulty: 'beginner' | 'intermediate' | 'advanced';
  features?: string[];
  projectType: 'plain' | 'react' | 'vue' | 'nextjs';
  previewImage?: string;
  author?: string;
}

export type TemplateCategory = 'plain' | 'react' | 'vue';

export interface TemplateCategoryInfo {
  id: TemplateCategory;
  name: string;
  icon: string;
  description: string;
  color: string;
}

export const TEMPLATE_CATEGORIES: TemplateCategoryInfo[] = [
  { id: 'plain', name: 'HTML / CSS / JS', icon: 'HTML', description: 'Basic static web starters', color: 'orange' },
  { id: 'react', name: 'React', icon: 'JSX', description: 'Basic React browser starter', color: 'cyan' },
  { id: 'vue', name: 'Vue', icon: 'VUE', description: 'Basic Vue 3 SFC starter', color: 'emerald' },
];

export type TemplatePayload =
  | { html: string; css: string; javascript: string }
  | { files: { path: string; content: string }[] };

const CUSTOM_TEMPLATES_KEY = 'static_editor_custom_templates';
const FAVORITE_TEMPLATES_KEY = 'static-editor:favorite-templates';
const RECENT_TEMPLATES_KEY = 'static-editor:recent-templates';

const reactStarter = createProjectOfType('react');
const vueStarter = createProjectOfType('vue');

/**
 * Basic coding starters only.
 * The ready-made website template catalog belongs exclusively to GB Coder and
 * is intentionally excluded from the standalone Static Editor product.
 */
const templateRegistry: Record<string, TemplatePayload | (() => Promise<TemplatePayload>)> = {
  'starter-blank': {
    html: `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Blank Canvas</title>
</head>
<body>
  <main>
    <h1>Blank Canvas</h1>
    <p>Start editing HTML, CSS, and JavaScript.</p>
  </main>
</body>
</html>`,
    css: `* {
  box-sizing: border-box;
  margin: 0;
  padding: 0;
}

body {
  font-family: system-ui, -apple-system, sans-serif;
  line-height: 1.6;
  padding: 2rem;
}`,
    javascript: `console.log('Blank canvas ready');`,
  },
  'starter-hello-world': {
    html: `<div class="card">
  <h1>Hello, World</h1>
  <p>Edit HTML, CSS, or JavaScript to see live updates.</p>
  <button id="counterBtn" type="button">Clicked 0 times</button>
</div>`,
    css: `body {
  margin: 0;
  min-height: 100vh;
  display: grid;
  place-items: center;
  font-family: system-ui, -apple-system, sans-serif;
  background: #0f172a;
  color: #f8fafc;
}

.card {
  padding: 2rem;
  border-radius: 12px;
  background: #1e293b;
  border: 1px solid #334155;
  text-align: center;
  max-width: 380px;
}

button {
  margin-top: 1rem;
  padding: 0.625rem 1.25rem;
  border-radius: 8px;
  border: 0;
  background: #3b82f6;
  color: #ffffff;
  font: inherit;
  cursor: pointer;
}`,
    javascript: `let count = 0;
const button = document.getElementById('counterBtn');
button?.addEventListener('click', () => {
  count += 1;
  button.textContent = \`Clicked \${count} \${count === 1 ? 'time' : 'times'}\`;
  console.log('Button clicked:', count);
});`,
  },
  'starter-react': {
    files: reactStarter.files.map((f) => ({ path: f.path, content: f.content })),
  },
  'starter-vue': {
    files: vueStarter.files.map((f) => ({ path: f.path, content: f.content })),
  },
};

const templateMetadata: Record<string, CodeTemplate> = {
  'starter-blank': {
    id: 'starter-blank',
    name: 'Blank HTML/CSS/JS',
    description: 'Minimal HTML5, CSS reset, and JavaScript entry point to start from scratch.',
    category: 'plain',
    subcategory: 'Starter',
    tags: ['html', 'css', 'javascript', 'blank', 'starter'],
    difficulty: 'beginner',
    features: ['Clean HTML5 boilerplate', 'CSS box-sizing reset', 'Live preview ready'],
    projectType: 'plain',
  },
  'starter-hello-world': {
    id: 'starter-hello-world',
    name: 'Hello World Counter',
    description: 'Minimal interactive HTML, CSS, and JavaScript starter with live DOM event handling.',
    category: 'plain',
    subcategory: 'Starter',
    tags: ['html', 'css', 'javascript', 'interactive', 'starter'],
    difficulty: 'beginner',
    features: ['DOM event listener', 'Console logging example', 'Responsive card layout'],
    projectType: 'plain',
  },
  'starter-react': {
    id: 'starter-react',
    name: 'React Starter',
    description: 'Minimal multi-file React 18 starter bundled directly in the browser.',
    category: 'react',
    subcategory: 'Starter',
    tags: ['react', 'jsx', 'multi-file', 'starter'],
    difficulty: 'beginner',
    features: ['React 18 JSX support', 'In-browser esbuild bundling', 'CDN package imports'],
    projectType: 'react',
  },
  'starter-vue': {
    id: 'starter-vue',
    name: 'Vue 3 SFC Starter',
    description: 'Minimal multi-file Vue 3 Single-File Component starter bundled directly in the browser.',
    category: 'vue',
    subcategory: 'Starter',
    tags: ['vue', 'sfc', 'multi-file', 'starter'],
    difficulty: 'beginner',
    features: ['Vue 3 <script setup>', 'Scoped SFC compiler', 'In-browser bundling'],
    projectType: 'vue',
  },
};

class EnhancedTemplateService {
  private static instance: EnhancedTemplateService;

  private constructor() {
    this.loadCustomTemplates();
  }

  public static getInstance(): EnhancedTemplateService {
    if (!EnhancedTemplateService.instance) {
      EnhancedTemplateService.instance = new EnhancedTemplateService();
    }
    return EnhancedTemplateService.instance;
  }

  private loadCustomTemplates() {
    try {
      if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
      const stored = localStorage.getItem(CUSTOM_TEMPLATES_KEY);
      if (stored) {
        const customTemplates = JSON.parse(stored) as CodeTemplate[];
        customTemplates.forEach((t) => {
          templateMetadata[t.id] = t;
        });
      }
    } catch (err) {
      console.warn('Failed to load custom templates', err);
    }
  }

  public saveCustomTemplate(template: CodeTemplate, payload: TemplatePayload) {
    templateMetadata[template.id] = template;
    templateRegistry[template.id] = payload;

    try {
      if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
      const stored = localStorage.getItem(CUSTOM_TEMPLATES_KEY) || '[]';
      const customTemplates = JSON.parse(stored) as (CodeTemplate & { payload: TemplatePayload })[];
      const existingIdx = customTemplates.findIndex((t) => t.id === template.id);
      const dataToStore = { ...template, payload };

      if (existingIdx >= 0) {
        customTemplates[existingIdx] = dataToStore;
      } else {
        customTemplates.push(dataToStore);
      }
      localStorage.setItem(CUSTOM_TEMPLATES_KEY, JSON.stringify(customTemplates));
    } catch (err) {
      console.error('Failed to save custom template', err);
    }
  }

  public getCustomTemplates(): CodeTemplate[] {
    try {
      if (typeof window === 'undefined' || typeof localStorage === 'undefined') return [];
      const stored = localStorage.getItem(CUSTOM_TEMPLATES_KEY);
      if (stored) {
        const customTemplates = JSON.parse(stored) as (CodeTemplate & { payload: TemplatePayload })[];
        return customTemplates.map((t) => {
          // eslint-disable-next-line @typescript-eslint/no-unused-vars
          const { payload, ...meta } = t;
          return meta as CodeTemplate;
        });
      }
    } catch (err) {
      console.warn('Failed to parse custom templates', err);
    }
    return [];
  }

  public deleteCustomTemplate(id: string) {
    delete templateMetadata[id];
    delete templateRegistry[id];
    try {
      if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
      const stored = localStorage.getItem(CUSTOM_TEMPLATES_KEY);
      if (stored) {
        const customTemplates = JSON.parse(stored) as (CodeTemplate & { payload: TemplatePayload })[];
        const filtered = customTemplates.filter((t) => t.id !== id);
        localStorage.setItem(CUSTOM_TEMPLATES_KEY, JSON.stringify(filtered));
      }
    } catch (err) {
      console.error('Failed to delete custom template', err);
    }
  }

  public registerTemplate(meta: CodeTemplate, payload: TemplatePayload | (() => Promise<TemplatePayload>)) {
    templateMetadata[meta.id] = meta;
    templateRegistry[meta.id] = payload;
  }

  public getAllTemplatesMetadata(): CodeTemplate[] {
    return Object.values(templateMetadata);
  }

  public getTemplatesByCategory(category: TemplateCategory): CodeTemplate[] {
    return Object.values(templateMetadata).filter((t) => t.category === category);
  }

  public searchTemplates(query: string): CodeTemplate[] {
    const lowercaseQuery = query.toLowerCase();
    return Object.values(templateMetadata).filter(
      (t) =>
        t.name.toLowerCase().includes(lowercaseQuery) ||
        t.description.toLowerCase().includes(lowercaseQuery) ||
        t.tags.some((tag) => tag.toLowerCase().includes(lowercaseQuery)) ||
        t.category.toLowerCase().includes(lowercaseQuery),
    );
  }

  public async getTemplateById(id: string): Promise<TemplatePayload | null> {
    try {
      if (!templateRegistry[id]) {
        const stored = localStorage.getItem(CUSTOM_TEMPLATES_KEY);
        if (stored) {
          const customTemplates = JSON.parse(stored) as (CodeTemplate & { payload: TemplatePayload })[];
          const found = customTemplates.find((t) => t.id === id);
          if (found && found.payload) {
            return found.payload;
          }
        }
      }

      const templateCode = templateRegistry[id];
      if (!templateCode) {
        console.error(`Template not found: ${id}`);
        return null;
      }

      if (typeof templateCode === 'function') {
        return await templateCode();
      }

      return templateCode;
    } catch (error) {
      console.error(`Failed to load template ${id}:`, error);
      return null;
    }
  }

  public getCategoriesWithCounts(): Array<TemplateCategoryInfo & { count: number }> {
    return TEMPLATE_CATEGORIES.map((cat) => ({
      ...cat,
      count: Object.values(templateMetadata).filter((t) => t.category === cat.id).length,
    }));
  }

  public getStats() {
    const all = Object.values(templateMetadata);
    return {
      total: all.length,
      categories: Object.keys(templateRegistry).length,
    };
  }

  public getFavorites(): string[] {
    try {
      if (typeof window === 'undefined' || typeof localStorage === 'undefined') return [];
      const stored = localStorage.getItem(FAVORITE_TEMPLATES_KEY);
      return stored ? JSON.parse(stored) : [];
    } catch {
      return [];
    }
  }

  public isFavorite(id: string): boolean {
    return this.getFavorites().includes(id);
  }

  public toggleFavorite(id: string): boolean {
    try {
      if (typeof window === 'undefined' || typeof localStorage === 'undefined') return false;
      const favs = this.getFavorites();
      const idx = favs.indexOf(id);
      let next: string[];
      let isNowFav = false;
      if (idx >= 0) {
        next = favs.filter((item) => item !== id);
      } else {
        next = [id, ...favs];
        isNowFav = true;
      }
      localStorage.setItem(FAVORITE_TEMPLATES_KEY, JSON.stringify(next));
      return isNowFav;
    } catch {
      return false;
    }
  }

  public getRecentTemplateIds(): string[] {
    try {
      if (typeof window === 'undefined' || typeof localStorage === 'undefined') return [];
      const stored = localStorage.getItem(RECENT_TEMPLATES_KEY);
      return stored ? JSON.parse(stored) : [];
    } catch {
      return [];
    }
  }

  public recordRecentTemplate(id: string): void {
    try {
      if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
      const recents = this.getRecentTemplateIds().filter((item) => item !== id);
      const next = [id, ...recents].slice(0, 10);
      localStorage.setItem(RECENT_TEMPLATES_KEY, JSON.stringify(next));
    } catch {
      // Ignored
    }
  }

  public validateTemplateCompatibility(template: CodeTemplate): {
    compatible: boolean;
    reason?: string;
    recommendedEditor: 'plain' | 'vscode';
    requiresSandbox?: boolean;
    runtimeNote?: string;
  } {
    if (template.projectType === 'plain') {
      return {
        compatible: true,
        recommendedEditor: 'plain',
        runtimeNote: 'Runs directly in browser live preview without bundler overhead.',
      };
    }
    return {
      compatible: true,
      recommendedEditor: 'plain',
      runtimeNote: 'Bundles directly in the browser for live preview.',
    };
  }
}

export const enhancedTemplateService = EnhancedTemplateService.getInstance();
