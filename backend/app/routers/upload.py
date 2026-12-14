import os
import uuid
import aiofiles
from fastapi import APIRouter, UploadFile, File, HTTPException
from ..config import IMAGES_DIR

router = APIRouter(prefix="/api/upload", tags=["Uploads"])
MAX_IMAGE_SIZE = 20 * 1024 * 1024
IMAGE_TYPES = {
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
    '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp',
}

def image_mime(header):
    if header.startswith(b'\xff\xd8\xff'):
        return 'image/jpeg'
    if header.startswith(b'\x89PNG\r\n\x1a\n'):
        return 'image/png'
    if header.startswith((b'GIF87a', b'GIF89a')):
        return 'image/gif'
    if header[:4] == b'RIFF' and header[8:12] == b'WEBP':
        return 'image/webp'
    if header.startswith(b'BM'):
        return 'image/bmp'
    return None

@router.post('/image')
async def upload_image(file: UploadFile = File(...)):
    filename = file.filename or 'uploaded_image.png'
    ext = os.path.splitext(filename)[1].lower()
    mime = IMAGE_TYPES.get(ext)
    if not mime or file.content_type != mime:
        raise HTTPException(400, '仅支持 JPEG、PNG、GIF、WebP、BMP 图片，且 MIME 必须匹配')
    unique_filename = f'{uuid.uuid4()}{ext}'
    dest_path = IMAGES_DIR / unique_filename
    size = 0
    header = bytearray()
    try:
        async with aiofiles.open(dest_path, 'wb') as out:
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_IMAGE_SIZE:
                    raise HTTPException(413, '图片不能超过 20MB')
                if len(header) < 12:
                    header.extend(chunk[:12 - len(header)])
                await out.write(chunk)
        if image_mime(bytes(header)) != mime:
            raise HTTPException(400, '图片文件头与格式不匹配')
    except Exception:
        dest_path.unlink(missing_ok=True)
        raise
    return {'status': 'success', 'url': f'/api/uploads/images/{unique_filename}',
            'filename': unique_filename, 'original_name': filename}
