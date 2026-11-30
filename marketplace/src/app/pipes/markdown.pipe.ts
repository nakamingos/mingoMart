import { Pipe, PipeTransform, SecurityContext } from '@angular/core';
import { marked } from 'marked';
import { DomSanitizer } from '@angular/platform-browser';

@Pipe({
  standalone: true,
  name: 'markdown'
})
export class MarkdownPipe implements PipeTransform {
  constructor(private sanitizer: DomSanitizer) {
    // Configure marked options
    marked.setOptions({
      breaks: true, // Adds <br> on single line breaks
      gfm: true     // GitHub Flavored Markdown
    });
  }

  transform(value: string): string {
    if (!value) return '';

    // Convert markdown to HTML and ensure we get a string
    const html = marked.parse(value).toString();

    // Comments come from anyone, and marked keeps raw HTML. Remove scripts, event handlers and
    // javascript: links. Never use bypassSecurityTrustHtml here: it turns this protection off.
    return this.sanitizer.sanitize(SecurityContext.HTML, html) ?? '';
  }
}
