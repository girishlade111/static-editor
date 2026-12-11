// Code Sharing & Export Service

export interface ShareableCode {
  html: string;
  css: string;
  javascript: string;
  externalLibraries: string[];
  timestamp: number;
  version: string;
}

export class ShareExportService {
  private static instance: ShareExportService;
  private readonly VERSION = '1.0.0';

  private constructor() {}

  public static getInstance(): ShareExportService {
    if (!ShareExportService.instance) {
      ShareExportService.instance = new ShareExportService();
    }
    return ShareExportService.instance;
  }

  /**
   * Compress code data using LZ-string-like compression
   */
  private compressData(data: string): string {
    // Simple base64 encoding with gzip-like compression
    try {
      const compressed = btoa(unescape(encodeURIComponent(data)));
      return compressed;
    } catch (error) {
      console.error('Compression failed:', error);
      return btoa(data);
    }
  }

  /**
   * Decompress code data
   */
  private decompressData(data: string): string {
    try {
      return decodeURIComponent(escape(atob(data)));
    } catch (error) {
      console.error('Decompression failed:', error);
      return atob(data);
    }
  }

  /**
   * Generate a shareable URL with encoded code
   */
  public generateShareableUrl(code: ShareableCode): string {
    const shareData: ShareableCode = {
      ...code,
      timestamp: Date.now(),
      version: this.VERSION,
    };

    const jsonString = JSON.stringify(shareData);
    const compressed = this.compressData(jsonString);
    
    const baseUrl = window.location.origin + window.location.pathname;
    return `${baseUrl}?code=${encodeURIComponent(compressed)}`;
  }

  /**
   * Load code from shareable URL
   */
  public loadFromUrl(codeParam: string): ShareableCode | null {
    try {
      const decompressed = this.decompressData(codeParam);
      const data: ShareableCode = JSON.parse(decompressed);
      
      // Validate required fields
      if (!data.html || !data.css || !data.javascript) {
        throw new Error('Invalid code data');
      }

      return data;
    } catch (error) {
      console.error('Failed to load code from URL:', error);
      return null;
    }
  }

  /**
   * Export code as ZIP file
   */
  public async exportAsZip(
    html: string,
    css: string,
    javascript: string,
    projectName: string = 'static-editor-project'
  ): Promise<Blob> {
    /*
     * Loaded on demand. A module-scope import put JSZip (95 kB) into the entry
     * chunk, because App statically imports this service for `fetchPreviewByID`.
     */
    const { default: JSZip } = await import('jszip');
    const zip = new JSZip();
    
    // Create project folder
    const projectFolder = zip.folder(projectName);
    if (!projectFolder) {
      throw new Error('Failed to create project folder');
    }

    // Add files
    projectFolder.file('index.html', this.generateCompleteHTML(html, css, javascript));
    projectFolder.file('style.css', css);
    projectFolder.file('script.js', javascript);
    projectFolder.file('README.md', this.generateReadme(projectName));

    // Generate ZIP
    return await zip.generateAsync({ type: 'blob' });
  }

  /**
   * Export code as single HTML file
   */
  public exportAsSingleHTML(
    html: string,
    css: string,
    javascript: string,
    title: string = 'Static Editor Project'
  ): string {
    return this.generateCompleteHTML(html, css, javascript, title);
  }

  /**
   * Download file
   */
  public downloadFile(content: Blob | string, filename: string): void {
    const blob = content instanceof Blob ? content : new Blob([content], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  /**
   * Copy code to clipboard
   */
  public async copyToClipboard(text: string): Promise<boolean> {
    try {
      // Use modern Clipboard API if available
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
      
      // Fallback for older browsers
      const textArea = document.createElement('textarea');
      textArea.value = text;
      textArea.style.position = 'fixed';
      textArea.style.left = '-999999px';
      textArea.style.top = '-999999px';
      document.body.appendChild(textArea);
      textArea.focus();
      textArea.select();
      
      try {
        const successful = document.execCommand('copy');
        return successful;
      } catch (err) {
        console.error('Fallback copy failed:', err);
        return false;
      } finally {
        document.body.removeChild(textArea);
      }
    } catch (error: any) {
      console.error('Copy to clipboard failed:', error);
      return false;
    }
  }

  /**
   * Export to CodePen
   */
  public exportToCodePen(
    html: string,
    css: string,
    javascript: string,
    title: string = 'Static Editor Project'
  ): void {
    const data = {
      html,
      css,
      js: javascript,
      title,
    };

    const form = document.createElement('form');
    form.action = 'https://codepen.io/pen/define';
    form.method = 'POST';
    form.target = '_blank';

    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = 'data';
    input.value = JSON.stringify(data);

    form.appendChild(input);
    document.body.appendChild(form);
    form.submit();
    document.body.removeChild(form);
  }

  /**
   * Export to JSFiddle
   */
  public exportToJSFiddle(
    html: string,
    css: string,
    javascript: string,
    title: string = 'Static Editor Project'
  ): void {
    const form = document.createElement('form');
    form.action = 'https://jsfiddle.net/api/post/library/pure/';
    form.method = 'POST';
    form.target = '_blank';

    const fields = [
      { name: 'html', value: html },
      { name: 'css', value: css },
      { name: 'js', value: javascript },
      { name: 'title', value: title },
    ];

    fields.forEach(field => {
      const input = document.createElement('input');
      input.type = 'hidden';
      input.name = field.name;
      input.value = field.value;
      form.appendChild(input);
    });

    document.body.appendChild(form);
    form.submit();
    document.body.removeChild(form);
  }

  /**
   * Generate complete HTML file
   */
  private generateCompleteHTML(
    html: string,
    css: string,
    javascript: string,
    title: string = 'Static Editor Project'
  ): string {
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title}</title>
  <style>
${css}
  </style>
</head>
<body>
${html}

  <script>
${javascript}
  </` + `script>
</body>
</html>`;
  }

  /**
   * Generate README file
   */
  public generateReadme(projectName: string): string {
    const publicOrigin = getPublicOrigin();
    const originLine = publicOrigin ? `Created with Static Editor (${publicOrigin})` : 'Created with Static Editor';
    return `# ${projectName}

${originLine}

## Project Structure

\`\`\`
${projectName}/
├── index.html    # Main HTML file
├── style.css     # Stylesheet
└── script.js     # JavaScript code
\`\`\`

## How to Use

1. Open \`index.html\` in your web browser
2. Edit the files as needed
3. Refresh the browser to see changes

---
Generated on: ${new Date().toLocaleDateString()}
`;
  }

  /**
   * Get share statistics
   */
  public getCodeStats(html: string, css: string, javascript: string) {
    return {
      htmlLines: html.split('\n').length,
      cssLines: css.split('\n').length,
      jsLines: javascript.split('\n').length,
      htmlChars: html.length,
      cssChars: css.length,
      jsChars: javascript.length,
      totalLines: html.split('\n').length + css.split('\n').length + javascript.split('\n').length,
      totalChars: html.length + css.length + javascript.length,
    };
  }
}

export const shareExportService = ShareExportService.getInstance();

export const getPublicOrigin = (): string => {
  const configured =
    typeof import.meta !== 'undefined' ? import.meta.env?.VITE_PUBLIC_ORIGIN?.trim() : '';
  if (configured) {
    return configured.replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null') {
    return window.location.origin.replace(/\/+$/, '');
  }
  return '';
};

export const generatePreviewShareURL = async (
  html: string,
  css: string,
  javascript: string
): Promise<{ url: string; id: string }> => {
  const response = await fetch('/api/share', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ html, css, javascript }),
  });

  if (response.ok) {
    const data = (await response.json()) as { url?: string; id: string };
    const rawUrl = data.url || `/preview/${encodeURIComponent(data.id)}`;
    const origin = getPublicOrigin();
    const resolvedUrl =
      rawUrl.startsWith('/') && origin ? `${origin}${rawUrl}` : rawUrl;
    return {
      url: resolvedUrl,
      id: data.id,
    };
  }

  if (response.status === 429) {
    throw new Error('TOO_MANY_SHARES');
  }

  if (response.status === 400) {
    throw new Error('EMPTY_PROJECT');
  }

  throw new Error('SHARE_FAILED');
};

export const fetchPreviewByID = async (
  shortId: string
): Promise<{ html: string; css: string; javascript: string; createdAt?: number }> => {
  const response = await fetch(`/api/preview?id=${encodeURIComponent(shortId)}`);

  if (response.ok) {
    const data = await response.json();
    return {
      html: data.html || '',
      css: data.css || '',
      javascript: data.javascript || '',
      createdAt: data.createdAt,
    };
  }

  if (response.status === 404) {
    throw new Error('PREVIEW_NOT_FOUND');
  }

  throw new Error('PREVIEW_LOAD_FAILED');
};

export const decodePreviewURL = (
  encodedString: string
): { html: string; css: string; javascript: string } => {
  try {
    const decodedString = decodeURIComponent(escape(atob(encodedString)));
    const decoded = JSON.parse(decodedString) as Partial<ShareableCode>;

    return {
      html: decoded.html || '',
      css: decoded.css || '',
      javascript: decoded.javascript || '',
    };
  } catch {
    return { html: '', css: '', javascript: '' };
  }
};
