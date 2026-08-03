const sharp = require("sharp");

/**
 * Compress and optionally resize an image buffer.
 *
 * SVGs pass through untouched.
 * PNGs stay as PNG (transparency preserved).
 * All other formats are converted to JPEG.
 *
 * EXIF orientation is applied (auto-rotate) and metadata stripped.
 *
 * @param {Buffer} fileBuffer - Raw image bytes
 * @param {string} mimetype - MIME type of the original file (e.g. "image/jpeg")
 * @param {object} [options]
 * @param {number} [options.maxWidth=1920] - Max output width in pixels
 * @param {number} [options.maxHeight=1920] - Max output height in pixels
 * @param {number} [options.quality=75] - Compression quality 1-100
 * @returns {Promise<{data: Buffer, mimetype: string, extension: string}>}
 */
const compressImage = async (fileBuffer, mimetype, options = {}) => {
    const { maxWidth = 1920, maxHeight = 1920, quality = 75 } = options;

    if (mimetype === "image/svg+xml") {
        return { data: fileBuffer, mimetype: "image/svg+xml", extension: "svg" };
    }

    if (mimetype === "image/png") {
        const data = await sharp(fileBuffer)
            .rotate()
            .resize({
                width: maxWidth,
                height: maxHeight,
                fit: "inside",
                withoutEnlargement: true,
            })
            .png({ quality })
            .toBuffer();
        return { data, mimetype: "image/png", extension: "png" };
    }

    const data = await sharp(fileBuffer)
        .rotate()
        .resize({
            width: maxWidth,
            height: maxHeight,
            fit: "inside",
            withoutEnlargement: true,
        })
        .jpeg({ quality })
        .toBuffer();
    return { data, mimetype: "image/jpeg", extension: "jpeg" };
};

module.exports = compressImage;
