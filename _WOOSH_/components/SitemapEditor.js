import { generateSitemap } from "../lib/sitemap-generator.js";

export class SitemapEditor extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    
    const style = document.createElement('style');
    style.textContent = `
      :host { display: block; margin: 1rem; padding: 1rem; border: 1px solid #ccc; background: #f9f9f9; }
      .entry { margin-bottom: 1rem; padding: 0.5rem; border-bottom: 1px solid #eee; }
    `;
    this.shadowRoot.appendChild(style);

    const template = document.createElement('template');
    template.innerHTML = `
      <div class="entry" data-id="${this.getAttribute('id')}">
        <h3>${this.getAttribute('title') || 'Untitled'}</h3>
        <input type="text" id="title" placeholder="Title" />
        <select id="changefreq">
          <option value="daily">Daily</option>
          <option value="weekly">Weekly</option>
          <option value="monthly">Monthly</option>
        </select>
        <input type="number" id="priority" placeholder="Priority (0.1-1.0)">
      </div>
    `;
    // Clone the template *contents* (not the <template> wrapper) into shadow DOM
    const clonedContent = template.content.cloneNode(true);
    this.shadowRoot.appendChild(clonedContent);
    
    const editBtn = document.createElement('button');
    editBtn.textContent = 'Save Sitemap';
    editBtn.style.display = 'block';
    editBtn.onclick = () => {
      generateSitemap();
    };
    this.shadowRoot.appendChild(editBtn);

    // Bind event listeners to the *live* shadow DOM nodes, not the template source
    this.shadowRoot.querySelectorAll('input').forEach(el => {
      el.addEventListener('change', (e) => {
        if (el.id === 'priority') this.updateEntry(this.dataset.id, { priority: parseFloat(e.target.value) });
      });
    });

    this.shadowRoot.querySelectorAll('select').forEach(el => {
      el.addEventListener('change', (e) => {
        this.updateEntry(this.dataset.id, { changefreq: e.target.value });
      });
    });
  }

  get id() { return this.getAttribute('id') || 'sitemap-entry'; }
  
  updateEntry(id, updates) {
    const entry = this.shadowRoot.querySelector(`[data-id="${id}"]`);
    if (!entry) return;
    
    if (updates.title !== undefined) entry.querySelector('#title').value = updates.title;
    if (updates.changefreq !== undefined) entry.querySelector('#changefreq').value = updates.changefreq;
    if (updates.priority !== undefined) entry.querySelector('#priority').value = updates.priority;
    
    const locAttr = entry.getAttribute('href') || '';
    if (updates.loc !== undefined && locAttr !== updates.loc) {
      entry.setAttribute('href', updates.loc);
    }
  }

  saveSitemap() {
    generateSitemap();
  }
}
