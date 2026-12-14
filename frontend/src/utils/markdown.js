function applyMarks(text, marks = []) {
  let t = text;
  marks.forEach((m) => {
    if (m.type === 'bold') t = `**${t}**`;
    else if (m.type === 'italic') t = `*${t}*`;
    else if (m.type === 'strike') t = `~~${t}~~`;
    else if (m.type === 'code') t = `\`${t}\``;
    else if (m.type === 'underline') t = `<u>${t}</u>`;
  });
  return t;
}

function childText(node) {
  return (node?.content || []).map((child) => walk(child)).join('');
}

function walk(node, ctx = {}) {
  if (!node) return '';
  if (node.type === 'text') return applyMarks(node.text || '', node.marks);
  if (node.type === 'hardBreak') return '\n';
  if (node.type === 'image') {
    const src = node.attrs?.src || '';
    const alt = node.attrs?.alt || '';
    return `![${alt}](${src})`;
  }
  if (node.type === 'horizontalRule') return '---';

  const children = node.content || [];

  switch (node.type) {
    case 'heading':
      return `${'#'.repeat(node.attrs?.level || 1)} ${childText(node)}`;
    case 'paragraph':
      return childText(node);
    case 'blockquote':
      return children.map((child) => walk(child)).join('\n').split('\n').map((line) => `> ${line}`).join('\n');
    case 'codeBlock': {
      const lang = node.attrs?.language || '';
      return `\`\`\`${lang}\n${childText(node)}\n\`\`\``;
    }
    case 'bulletList':
      return children.map((child) => walk(child, { parentType: 'bulletList' })).join('\n');
    case 'orderedList':
      return children.map((child, index) => walk(child, { parentType: 'orderedList', index })).join('\n');
    case 'listItem': {
      const inner = children.map((child) => walk(child)).join('\n').trim();
      const prefix = ctx.parentType === 'orderedList' ? `${(ctx.index ?? 0) + 1}. ` : '- ';
      return `${prefix}${inner.replace(/\n/g, '\n  ')}`;
    }
    case 'table': {
      const rows = children.map((row) => walk(row));
      if (!rows.length) return '';
      const colCount = Math.max(1, (children[0]?.content || []).length);
      const separator = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`;
      return [rows[0], separator, ...rows.slice(1)].join('\n');
    }
    case 'tableRow':
      return `| ${children.map((cell) => walk(cell).replace(/\n/g, ' ').trim()).join(' | ')} |`;
    case 'tableHeader':
    case 'tableCell':
      return childText(node);
    case 'doc':
      return children.map((child) => walk(child)).join('\n\n');
    default:
      return children.map((child) => walk(child)).join('');
  }
}

export function tiptapJsonToMarkdown(doc) {
  if (!doc) return '';
  if (typeof doc === 'string') {
    try {
      doc = JSON.parse(doc);
    } catch {
      return doc;
    }
  }
  return walk(doc).trim();
}

export function makeSummary(markdown, limit = 150) {
  if (!markdown) return '';
  return markdown.replace(/[#*`>_\-\[\]()]/g, '').replace(/\s+/g, ' ').trim().slice(0, limit);
}
