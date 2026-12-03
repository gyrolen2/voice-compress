from PIL import Image, ImageDraw

for size in (192, 512):
    image = Image.new('RGB', (size, size), '#193e36')
    draw = ImageDraw.Draw(image)
    unit = size / 512
    for x, height in [(159, 112), (224, 208), (289, 272), (354, 160)]:
        width = 29 * unit
        draw.rounded_rectangle(((x - 14.5) * unit, (256 - height / 2) * unit, (x + 14.5) * unit, (256 + height / 2) * unit), radius=width / 2, fill='#f4f4ed')
    image.save(f'voice-test/icon-{size}.png')
