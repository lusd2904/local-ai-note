import pytest
from app.config import IMAGES_DIR
from app.routers import upload
from app.services.export_service import ExportService


@pytest.mark.parametrize('filename,mime,content', [
    ('x.svg', 'image/svg+xml', b'<svg onload="evil()"/>'),
    ('x.png', 'image/png', b'<script>evil()</script>'),
    ('x.jpg', 'image/jpeg', b'\x89PNG\r\n\x1a\n'),
    ('x.png', 'text/html', b'\x89PNG\r\n\x1a\n'),
])
def test_reject_unsafe_images(client, filename, mime, content):
    before = set(IMAGES_DIR.iterdir())
    response = client.post('/api/upload/image', files={'file': (filename, content, mime)})
    assert response.status_code == 400
    assert set(IMAGES_DIR.iterdir()) == before


def test_image_size_limit_cleans_file(client, monkeypatch):
    monkeypatch.setattr(upload, 'MAX_IMAGE_SIZE', 32)
    before = set(IMAGES_DIR.iterdir())
    response = client.post('/api/upload/image', files={'file': ('large.png', b'\x89PNG\r\n\x1a\n' + b'x'*40, 'image/png')})
    assert response.status_code == 413
    assert set(IMAGES_DIR.iterdir()) == before


@pytest.mark.parametrize('name,mime,content', [('x.jpg', 'image/jpeg', b'\xff\xd8\xffxxxx'),
    ('x.png', 'image/png', b'\x89PNG\r\n\x1a\n'), ('x.gif', 'image/gif', b'GIF89axyz'),
    ('x.webp', 'image/webp', b'RIFFxxxxWEBP'), ('x.bmp', 'image/bmp', b'BMxxxx')])
def test_upload_image_magic(client, name, mime, content):
    response = client.post('/api/upload/image', files={'file': (name, content, mime)})
    assert response.status_code == 200
    assert client.get(response.json()['url']).content == content


def test_export_escaped_offline_and_unique_paths():
    png_bytes = b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR'
    img_file = IMAGES_DIR / 'export_sample.png'
    img_file.write_bytes(png_bytes)
    md_body = (
        '<script>body()</script>\n\n'
        '# Header\n\n'
        '> 引用内容\n\n'
        '```html\n<div>hi & 1</div>\n```\n\n'
        '| 列A | 列B |\n| --- | --- |\n| 1 | 2 |\n\n'
        '[bad](javascript:alert(1)) [ok](https://example.com)\n\n'
        '![sample](/api/uploads/images/export_sample.png)\n'
    )
    paths = [ExportService.export_html('../<script>alert(1)</script>', md_body,
                                     ['<img onerror="evil()">'], '<svg onload="evil()">') for _ in range(2)]
    assert paths[0] != paths[1]
    text = paths[0].read_text()
    assert '<script>' not in text and '<img onerror' not in text and '<svg onload' not in text
    assert 'javascript:alert' not in text and '&lt;script&gt;' in text
    assert '<blockquote>' in text and '&gt; 引用内容' not in text
    assert '&lt;div&gt;hi &amp; 1&lt;/div&gt;' in text and '&amp;lt;' not in text
    assert '<table>' in text and '<th>列A</th>' in text
    assert 'data:image/png;base64,' in text
    assert 'cdn.tailwindcss.com' not in text
    assert '<style>' in text and 'Content-Security-Policy' in text
    assert all(p.name.startswith('.._') is False for p in paths)
