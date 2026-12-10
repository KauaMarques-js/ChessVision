"""Local, calibrated 2D board recognition. Never sends images or plays moves."""
from __future__ import annotations

import base64
import json
from PIL import Image, ImageChops, ImageStat, ImageDraw
import chess

PIECE_LABELS={'.':'Casa vazia','P':'Peão branco','N':'Cavalo branco','B':'Bispo branco',
              'R':'Torre branca','Q':'Dama branca','K':'Rei branco','p':'Peão preto',
              'n':'Cavalo preto','b':'Bispo preto','r':'Torre preta','q':'Dama preta','k':'Rei preto'}


class UncertainSquareError(ValueError):
    def __init__(self,row,col,orientation,matches):
        self.row,self.col=row,col
        self.matches=matches
        self.symbol=matches[0][1]
        square=chess.square_name(square_at(row,col,orientation))
        super().__init__(f'Casa {square}: peça incerta. Aguarde a área ficar visível.')


def outside_position(bbox, window_size, screen_size, margin=12):
    """Place the viewer outside the source without resizing its board."""
    left,top,right,bottom=bbox
    ww,wh=window_size
    sw,sh=screen_size
    if ww>sw or wh>sh:return None
    x=max(0,min(left,sw-ww))
    y=max(0,min(top,sh-wh))
    for px,py in ((right+margin,y),(left-margin-ww,y),(x,bottom+margin),(x,top-margin-wh)):
        if 0<=px<=sw-ww and 0<=py<=sh-wh:
            return px,py
    return None


def _similar(a, b):
    return all(abs(x-y) <= 12 for x, y in zip(a, b))


def _grid_spans(colors):
    """Find eight alternating, equally sized runs without resizing pixels."""
    runs = []
    start, anchor = 0, colors[0]
    for position, color in enumerate(colors[1:], 1):
        if not _similar(color, anchor):
            runs.append((start, position, anchor))
            start, anchor = position, color
    runs.append((start, len(colors), anchor))
    spans = []
    for index in range(len(runs)-7):
        group = runs[index:index+8]
        lengths = [end-start for start, end, _ in group]
        if min(lengths) < 20 or max(lengths)-min(lengths) > 2:
            continue
        if sum(abs(a-b) for a, b in zip(group[0][2], group[1][2])) < 45:
            continue
        if all(_similar(item[2], group[n % 2][2]) for n, item in enumerate(group)):
            spans.append((group[0][0], group[-1][1]))
    return spans


def _verify_checkerboard(pixels, w, h, bbox):
    """Validate that bbox bounds an 8x8 checkerboard; return matching tile count or 0."""
    left, top, right, bottom = bbox
    if left < 0 or top < 0 or right > w or bottom > h:
        return 0
    bw, bh = right - left, bottom - top
    if min(bw, bh) < 160 or abs(bw - bh) > 4:
        return 0
    cell_w, cell_h = bw / 8.0, bh / 8.0
    offsets = ((.10, .10), (.90, .10), (.10, .90), (.90, .90),
               (.50, .07), (.50, .93), (.07, .50), (.93, .50))
    samples = [[], []]
    tiles = []
    for row in range(8):
        for col in range(8):
            pts = [pixels[min(w - 1, max(0, int(left + (col + dx) * cell_w))),
                          min(h - 1, max(0, int(top + (row + dy) * cell_h)))]
                   for dx, dy in offsets]
            parity = (row + col) % 2
            samples[parity].extend(pts)
            tiles.append((row, col, parity, pts))
    backgrounds = [tuple(sorted(p[c] for p in group)[len(group) // 2] for c in range(3))
                   for group in samples]
    contrast = sum(abs(a - b) for a, b in zip(*backgrounds))
    if contrast < 40:
        return 0
    max_dist = max(42.0, contrast * 0.42)
    bg0, bg1 = backgrounds[0], backgrounds[1]
    total_matching = 0
    row_counts = [0] * 8
    col_counts = [0] * 8
    for row, col, parity, pts in tiles:
        same_bg = bg1 if parity else bg0
        other_bg = bg0 if parity else bg1
        matched_pts = 0
        for p in pts:
            d_same = abs(p[0] - same_bg[0]) + abs(p[1] - same_bg[1]) + abs(p[2] - same_bg[2])
            d_other = abs(p[0] - other_bg[0]) + abs(p[1] - other_bg[1]) + abs(p[2] - other_bg[2])
            if d_same <= max_dist and d_same < d_other * 0.65:
                matched_pts += 1
        if matched_pts >= 5:
            total_matching += 1
            row_counts[row] += 1
            col_counts[col] += 1
    if total_matching >= 54 and min(row_counts) >= 5 and min(col_counts) >= 5:
        return total_matching
    return 0


def _find_peaks(scores, min_score, start=1):
    peaks = []
    n = len(scores)
    for i in range(start, n):
        s = scores[i]
        if s < min_score:
            continue
        left_s = scores[i - 1] if i > start else 0
        right_s = scores[i + 1] if i + 1 < n else 0
        if s >= left_s and s >= right_s:
            if peaks and i - peaks[-1] == 1:
                if s > scores[peaks[-1]]:
                    peaks[-1] = i
            else:
                peaks.append(i)
    return peaks


def _has_near_peak(peaks, target, tol):
    for p in peaks:
        if abs(p - target) <= tol:
            return True
        if p > target + tol:
            break
    return False


def _dedupe_boards(scored_boxes):
    """Keep highest-scoring non-overlapping boards."""
    ordered = sorted(scored_boxes, key=lambda item: (item[0], (item[1][2] - item[1][0]) * (item[1][3] - item[1][1])), reverse=True)
    kept = []
    for _, box in ordered:
        l1, t1, r1, b1 = box
        area1 = (r1 - l1) * (b1 - t1)
        overlap = False
        for l2, t2, r2, b2 in kept:
            iw = max(0, min(r1, r2) - max(l1, l2))
            ih = max(0, min(b1, b2) - max(t1, t2))
            if iw * ih > 0.5 * min(area1, (r2 - l2) * (b2 - t2)):
                overlap = True
                break
        if not overlap:
            kept.append(box)
    return sorted(kept)


def _edge_bytes(image, dx, dy):
    shifted = ImageChops.offset(image, dx, dy)
    diff = ImageChops.difference(image, shifted)
    r, g, b = diff.split()
    mag = ImageChops.lighter(ImageChops.lighter(r, g), b)
    return mag.point(lambda v: 1 if v >= 14 else 0).tobytes()


def _detect_boards_gradient(image):
    """Locate 8x8 checkerboards via periodic edge projections (handles anti-aliasing and textures)."""
    w, h = image.size
    scale = max(1, max(w, h) // 640)
    small = image.resize((max(1, w // scale), max(1, h // scale)), Image.Resampling.BOX) if scale > 1 else image
    sw, sh = small.size
    if min(sw, sh) < 40:
        return []

    dx_bytes = _edge_bytes(small, 1, 0)
    dy_bytes = _edge_bytes(small, 0, 1)

    min_cell_s = max(5.0, 20.0 / scale)
    max_cell_s = min(sw, sh) / 8.0
    band_h = max(16, sh // 12)
    band_step = max(8, band_h // 2)

    coarse_h = []
    seen_h = []
    for y0 in range(0, max(1, sh - band_h + 1), band_step):
        y_end = min(sh, y0 + band_h)
        row_indices = range(y0, y_end, 2 if (y_end - y0) > 20 else 1)
        sampled_rows = len(row_indices)
        col_scores = [0] * sw
        for y in row_indices:
            row_slice = dx_bytes[y * sw:(y + 1) * sw]
            for x, val in enumerate(row_slice):
                if val:
                    col_scores[x] += 1
        peaks = _find_peaks(col_scores, 0.45 * sampled_rows)
        for i in range(len(peaks)):
            pi = peaks[i]
            for j in range(i + 1, len(peaks)):
                span6 = peaks[j] - pi
                if span6 < 6 * min_cell_s:
                    continue
                if span6 > 6 * max_cell_s:
                    break
                step = span6 / 6.0
                tol = max(1.5, step * 0.08)
                if sum(_has_near_peak(peaks, pi + k * step, tol) for k in range(1, 6)) >= 4:
                    ls, rs = pi - step, peaks[j] + step
                    if ls >= -4 and rs <= sw + 4:
                        if not any(abs(ls - sl) <= max(2.0, step * 0.2) and abs(rs - sr) <= max(2.0, step * 0.2)
                                   for sl, sr, _ in seen_h):
                            seen_h.append((ls, rs, step))
                            coarse_h.append((ls, rs, step))

    if not coarse_h:
        return []

    pixels = image.load()

    def _refine_axis(L0, L1, ortho0, ortho1, horizontal):
        cell = (L1 - L0) / 8.0
        search_r = max(4, scale * 3)
        max_pos = w if horizontal else h
        max_ortho = h if horizontal else w
        o_start = max(0, int(ortho0 + cell * 0.15))
        o_end = min(max_ortho, int(ortho1 - cell * 0.15))
        if o_end <= o_start:
            return round(L0), round(L1)
        o_step = max(1, (o_end - o_start) // 40)
        o_samples = range(o_start, o_end, o_step)
        lines = []
        for k in range(1, 8):
            expected = round(L0 + k * cell)
            best_pos = expected
            best_score = -1
            for pos in range(max(1, expected - search_r), min(max_pos, expected + search_r + 1)):
                score = 0
                if horizontal:
                    for o in o_samples:
                        p0, p1 = pixels[pos - 1, o], pixels[pos, o]
                        d = max(abs(p0[0] - p1[0]), abs(p0[1] - p1[1]), abs(p0[2] - p1[2]))
                        score += 40 if d > 40 else d
                else:
                    for o in o_samples:
                        p0, p1 = pixels[o, pos - 1], pixels[o, pos]
                        d = max(abs(p0[0] - p1[0]), abs(p0[1] - p1[1]), abs(p0[2] - p1[2]))
                        score += 40 if d > 40 else d
                if score > best_score:
                    best_score = score
                    best_pos = pos
            lines.append(best_pos)
        cw = (lines[6] - lines[0]) / 6.0
        if cw < 20:
            return round(L0), round(L1)
        estimates = sorted(lines[k - 1] - k * cw for k in range(1, 8))
        start = round(estimates[3])
        end = round(start + 8 * cw)
        return start, end

    scored = []
    for ls, rs, step in coarse_h:
        x0 = max(1, int(round(ls)))
        x1 = min(sw - 1, int(round(rs)))
        if x1 - x0 < 30:
            continue
        col_step = max(1, (x1 - x0) // 40)
        cols = list(range(x0, x1, col_step))
        sampled_cols = len(cols)
        row_scores = [0] * sh
        for y in range(1, sh):
            base = y * sw
            s = 0
            for x in cols:
                if dy_bytes[base + x]:
                    s += 1
            row_scores[y] = s
        ypeaks = _find_peaks(row_scores, 0.45 * sampled_cols)
        for i in range(len(ypeaks)):
            qi = ypeaks[i]
            for j in range(i + 1, len(ypeaks)):
                vspan6 = ypeaks[j] - qi
                if abs(vspan6 - 6 * step) > max(3.0, step * 0.25):
                    if vspan6 > 6 * step + max(3.0, step * 0.25):
                        break
                    continue
                vstep = vspan6 / 6.0
                vtol = max(1.5, vstep * 0.12)
                if sum(_has_near_peak(ypeaks, qi + k * vstep, vtol) for k in range(1, 6)) >= 4:
                    ts, bs = qi - vstep, ypeaks[j] + vstep
                    L0, R0 = ls * scale, rs * scale
                    T0, B0 = ts * scale, bs * scale
                    left, right = _refine_axis(L0, R0, T0, B0, True)
                    top, bottom = _refine_axis(T0, B0, left, right, False)
                    bbox = (max(0, left), max(0, top), min(w, right), min(h, bottom))
                    score = _verify_checkerboard(pixels, w, h, bbox)
                    if score:
                        scored.append((score, bbox))
    return scored


def detect_boards(image, excluded_regions=()):
    """Return pixel rectangles of visible 8x8 checkerboards.

    Detection locates geometry, not pieces or the side to move. Ambiguous
    candidates must be reviewed by the user before calibration.
    """
    image = image.convert('RGB')
    if excluded_regions:
        image=image.copy()
        draw=ImageDraw.Draw(image)
        for left,top,right,bottom in excluded_regions:
            if right>left and bottom>top:
                draw.rectangle((left,top,right-1,bottom-1),fill='#111723')
    w, h = image.size
    if min(w, h) < 160:
        return []
    pixels = image.load()
    scored = []
    horizontal = set()
    for y in range(0, h, max(1, h//200)):
        for left, right in _grid_spans([pixels[x, y] for x in range(w)]):
            horizontal.add((left, right, y))
    if horizontal:
        vertical = []
        for x in range(0, w, max(1, w//240)):
            for top, bottom in _grid_spans([pixels[x, y] for y in range(h)]):
                vertical.append((top, bottom, x))
        candidates = set()
        for left, right, y in horizontal:
            for top, bottom, x in vertical:
                if left <= x < right and top <= y < bottom and abs((right-left)-(bottom-top)) <= 2:
                    candidates.add((left, top, right, bottom))
        for bbox in sorted(candidates):
            score = _verify_checkerboard(pixels, w, h, bbox)
            if score:
                scored.append((score, bbox))
    if not scored:
        scored.extend(_detect_boards_gradient(image))
    return _dedupe_boards(scored)


def refine_board_region(image,bbox):
    """Snap a slightly padded/manual rectangle to the observed grid edges."""
    left,top,right,bottom=bbox
    margin=max(12,round(min(right-left,bottom-top)/24))
    region=(max(0,left-margin),max(0,top-margin),min(image.width,right+margin),min(image.height,bottom+margin))
    if region[2]<=region[0] or region[3]<=region[1]:return bbox
    matches=[]
    for x,y,r,b in detect_boards(image.crop(region)):
        candidate=(x+region[0],y+region[1],r+region[0],b+region[1])
        if all(abs(a-z)<=margin*2 for a,z in zip(candidate,bbox)):
            matches.append(candidate)
    return min(matches,key=lambda candidate:sum(abs(a-b) for a,b in zip(candidate,bbox))) if matches else bbox


def square_at(row, col, orientation):
    return chess.square(7-col if orientation == 'black' else col,
                        row if orientation == 'black' else 7-row)


def feature(tile, suppress_color=False):
    # Preserve absolute foreground ink, masking the background. SVG pieces may
    # contain grey strokes whose polarity changes on light versus dark squares.
    if 'A' in tile.getbands() or 'transparency' in tile.info:
        rgba=tile.convert('RGBA')
        tile=Image.alpha_composite(Image.new('RGBA',rgba.size,(160,160,160,255)),rgba)
    tile=tile.convert('RGB')
    if suppress_color:
        red,green,blue=tile.split()
        saturation=ImageChops.subtract(ImageChops.lighter(ImageChops.lighter(red,green),blue),
                                       ImageChops.darker(ImageChops.darker(red,green),blue))
        corners=[tile.getpixel(p) for p in ((0,0),(tile.width-1,0),(0,tile.height-1),(tile.width-1,tile.height-1))]
        background=tuple(sorted(p[c] for p in corners)[2] for c in range(3))
        tile=Image.composite(Image.new('RGB',tile.size,background),tile,saturation.point(lambda v:255 if v>48 else 0))
    tile = tile.resize((32, 32), Image.Resampling.LANCZOS)
    corners = [tile.getpixel(p) for p in ((2, 2), (29, 2), (2, 29), (29, 29))]
    background=tuple(sorted(pixel[channel] for pixel in corners)[2] for channel in range(3))
    difference=ImageChops.difference(tile,Image.new('RGB',tile.size,background))
    red,green,blue=difference.split()
    mask=ImageChops.lighter(ImageChops.lighter(red,green),blue).point(lambda value:min(255,value*20))
    ink=Image.composite(tile.convert('L'),Image.new('L',tile.size,128),mask)
    mask,ink=mask.crop((3,3,29,29)),ink.crop((3,3,29,29))
    return Image.merge('RGB',(mask,ink,ink))


def colored_effect(tile):
    sample=tile.convert('RGB').resize((16,16))
    corners=[sample.getpixel(p) for p in ((0,0),(15,0),(0,15),(15,15))]
    background=tuple(sorted(p[c] for p in corners)[2] for c in range(3))
    return sum(max(p)-min(p)>50 and max(abs(a-b) for a,b in zip(p,background))>45
               for p in (sample.getpixel((x,y)) for y in range(16) for x in range(16)))>=12


class ScreenBoardReader:
    """Templates come from the user's initial board, with all twelve pieces.

    Saved feature references can be reused on a mid-game board. A different
    theme still requires calibration. Ambiguous squares reject the snapshot.
    """
    def __init__(self, image, orientation='white'):
        if orientation not in ('white', 'black'):
            raise ValueError('Orientação inválida')
        if min(image.size) < 160 or abs(image.width-image.height) > 4:
            raise ValueError('Selecione somente as 64 casas de um tabuleiro quadrado (mínimo 160 px).')
        self.orientation = orientation
        self.profile_name='Calibração inicial'
        self.size = image.size
        self.templates = {}
        initial = chess.Board()
        for row in range(8):
            for col in range(8):
                piece = initial.piece_at(square_at(row, col, orientation))
                symbol = piece.symbol() if piece else '.'
                self.templates.setdefault(symbol, []).append(self._tile(image, row, col))
        # A wrong region or nearly identical pieces cannot be calibrated safely.
        samples = {s: ts[0] for s, ts in self.templates.items()}
        for symbol, tile in samples.items():
            if any(self._distance(tile, other) < 1.5
                   for s, other in samples.items() if s != symbol):
                raise ValueError('Peças indistinguíveis. Confira a região e use a posição inicial, sem animações.')
        # Calibration must generalize across repeated pawns, rather than
        # "recognizing" an empty starting square as a pawn from its own sample.
        for symbol in ('P','p'):
            group=self.templates[symbol]
            for index,tile in enumerate(group):
                same=min(self._distance(tile,other) for i,other in enumerate(group) if i!=index)
                different=min(self._distance(tile,other) for key,values in self.templates.items()
                              if key!=symbol for other in values)
                if same+.8>=different:
                    raise ValueError('Peões iniciais inconsistentes. Volte à posição inicial e confira os limites da área.')

    def _tile(self, image, row, col):
        w, h = image.size
        return feature(image.crop((round(col*w/8), round(row*h/8),
                                   round((col+1)*w/8), round((row+1)*h/8))))

    def for_region(self,size,orientation=None):
        if min(size)<160 or abs(size[0]-size[1])>4:
            raise ValueError('Região inválida para o tabuleiro.')
        orientation=orientation or self.orientation
        if orientation not in ('white','black'):raise ValueError('Orientação inválida')
        reader=object.__new__(type(self))
        reader.orientation=orientation
        reader.size=tuple(size)
        reader.templates=self.templates
        reader.profile_name=getattr(self,'profile_name','Calibração inicial')
        return reader

    @classmethod
    def new_profile(cls,size,orientation='white',name='Tema personalizado'):
        reader=object.__new__(cls)
        reader.size=tuple(size)
        reader.orientation=orientation
        reader.profile_name=str(name).strip()[:80] or 'Tema personalizado'
        reader.templates={symbol:[] for symbol in PIECE_LABELS}
        return reader.for_region(size,orientation)

    @property
    def missing_symbols(self):
        return [symbol for symbol in PIECE_LABELS if not self.templates.get(symbol)]

    def add_example(self,image,row,col,symbol):
        if symbol not in PIECE_LABELS or not 0<=row<8 or not 0<=col<8:
            raise ValueError('Escolha uma peça e uma casa válida.')
        if image.size!=self.size:raise ValueError('A área mudou; reinicie o ensino deste perfil.')
        self.add_tile(symbol,image.crop((round(col*image.width/8),round(row*image.height/8),
                                        round((col+1)*image.width/8),round((row+1)*image.height/8))))

    def add_tile(self,symbol,image):
        if symbol not in PIECE_LABELS:raise ValueError('Escolha o tipo de peça.')
        if min(image.size)<12:raise ValueError('O exemplo precisa mostrar a casa inteira.')
        if len(self.templates[symbol])>=64 or sum(map(len,self.templates.values()))>=256:
            raise ValueError('Limite de exemplos atingido; remova um exemplo ou crie outro perfil.')
        self.templates[symbol].append(feature(image))

    def save(self,path,allow_incomplete=False):
        if self.missing_symbols and not allow_incomplete:raise ValueError('Complete os exemplos de todas as peças antes de salvar.')
        # Only normalized piece features: never full desktop screenshots.
        data={'format':'foreground-ink-v2','size':self.size,'orientation':self.orientation,
              'profile_name':self.profile_name,
              'templates':{symbol:[base64.b64encode(tile.tobytes()).decode('ascii') for tile in tiles]
                           for symbol,tiles in self.templates.items()}}
        temporary=path.with_suffix('.tmp')
        temporary.write_text(json.dumps(data),encoding='utf-8')
        temporary.replace(path)

    @classmethod
    def load(cls,path,allow_incomplete=False):
        if path.stat().st_size>1000000:raise ValueError('Referências salvas inválidas')
        data=json.loads(path.read_text(encoding='utf-8'))
        if not isinstance(data,dict):raise ValueError('Referências salvas inválidas')
        if data.get('format')!='foreground-ink-v2':raise ValueError('Perfil antigo: ensine as peças novamente nesta versão.')
        templates=data.get('templates')
        if not isinstance(templates,dict) or set(templates)!=set('.KQRBNPkqrbnp'):
            raise ValueError('Referências de peças incompletas')
        decoded={}
        for symbol,tiles in templates.items():
            if not isinstance(tiles,list) or not (0 if allow_incomplete else 1)<=len(tiles)<=64:raise ValueError('Referências inválidas')
            decoded[symbol]=[]
            for tile in tiles:
                raw=base64.b64decode(tile,validate=True)
                if len(raw)!=26*26*3:raise ValueError('Referência de peça inválida')
                decoded[symbol].append(Image.frombytes('RGB',(26,26),raw))
        reader=object.__new__(cls)
        reader.templates=decoded
        reader.profile_name=str(data.get('profile_name','Calibração inicial'))[:80]
        reader.orientation=data.get('orientation')
        reader.size=tuple(data.get('size',()))
        if len(reader.size)!=2 or not all(isinstance(v,int) for v in reader.size):
            raise ValueError('Tamanho das referências inválido')
        return reader.for_region(reader.size)

    @staticmethod
    def _distance(a, b):
        return sum(ImageStat.Stat(ImageChops.difference(a, b)).mean)/3

    @staticmethod
    def _uncertain(matches,colored=False):
        distance,runner_up=matches[0][0],matches[1][0]
        if colored:return distance>24 or runner_up-distance<20 or runner_up<distance*2.5
        return distance>12 or runner_up-distance<1.2 or (distance>10 and runner_up<distance*1.8)

    def _matches(self,tile):
        matches=sorted((min(self._distance(tile,t) for t in templates),symbol)
                       for symbol,templates in self.templates.items())
        if self._uncertain(matches):
            # Subpixel rasterization and slightly offset crops can move an
            # outline by one normalized pixel. Compare every class with the
            # same bounded shifts, retaining the confidence/margin checks.
            shifted=[ImageChops.offset(tile,dx,dy) for dx,dy in
                     ((-1,-1),(-1,0),(-1,1),(0,-1),(0,1),(1,-1),(1,0),(1,1))]
            matches=sorted((min(distance,min(self._distance(other,t)
                           for other in shifted for t in self.templates[symbol])),symbol)
                           for distance,symbol in matches)
        return matches

    @staticmethod
    def _resolve_move(board, observations, uncertain):
        """Resolve at most two close visual ties using a unique legal move.

        Never fills in a hidden board or overrides a confident classification.
        At least one changed square must be visually certain.
        """
        if board is None or not board.is_valid() or len(uncertain)>2:
            return None
        candidates=[]
        before=board.piece_map()
        # Include the unchanged position: a tie resolved on the last move must
        # remain readable on subsequent frames, without inventing another move.
        for move in [None,*board.legal_moves]:
            candidate=board.copy(stack=False)
            if move is not None:candidate.push(move)
            changed_certain=False
            for square,matches in observations.items():
                piece=candidate.piece_at(square)
                expected=piece.symbol() if piece else '.'
                if square in uncertain:
                    distance=next((d for d,s in matches if s==expected),float('inf'))
                    if distance>14 or distance-matches[0][0]>4:
                        break
                elif matches[0][1]!=expected:
                    break
                elif candidate.piece_at(square)!=before.get(square):
                    changed_certain=True
            else:
                if changed_certain or move is None:candidates.append(candidate.board_fen())
        return candidates[0] if len(candidates)==1 else None

    def read(self, image, board=None):
        if self.missing_symbols:
            missing=', '.join(PIECE_LABELS[symbol] for symbol in self.missing_symbols)
            raise ValueError('Perfil incompleto: cadastre '+missing)
        if image.size != self.size:
            raise ValueError('Tamanho alterado; calibre o tabuleiro novamente.')
        signature=tuple((s,tuple(id(t) for t in ts)) for s,ts in self.templates.items())
        if signature!=getattr(self,'_cache_signature',None):
            self._cache_signature=signature
            self._square_cache={}
        previous_board=board
        board = chess.Board(None)
        observations={}
        uncertain={}
        for row in range(8):
            for col in range(8):
                raw=image.crop((round(col*image.width/8),round(row*image.height/8),
                                round((col+1)*image.width/8),round((row+1)*image.height/8)))
                key=(raw.mode,raw.size,raw.tobytes())
                cached=self._square_cache.get((row,col))
                if cached and cached[0]==key:
                    symbol=cached[1]
                    observations[square_at(row,col,self.orientation)]=[(0,symbol)]
                    if symbol!='.':board.set_piece_at(square_at(row,col,self.orientation),chess.Piece.from_symbol(symbol))
                    continue
                tile = feature(raw)
                matches = self._matches(tile)
                colored=False
                if self._uncertain(matches) and colored_effect(raw):
                    # Check/checkmate effects can be radial gradients rather
                    # than flat colors. Colored pixels are background in the
                    # neutral-piece fallback; all confidence checks still apply.
                    matches=self._matches(feature(raw,suppress_color=True))
                    colored=True
                (distance, symbol), (runner_up, _) = matches[:2]
                # Small light/dark-square variation is accepted only when the
                # winning piece remains well separated from the runner-up.
                if self._uncertain(matches) and self._uncertain(matches,colored):
                    if previous_board is None:
                        raise UncertainSquareError(row,col,self.orientation,matches[:2])
                    uncertain[square_at(row,col,self.orientation)]=UncertainSquareError(row,col,self.orientation,matches[:2])
                else:self._square_cache[row,col]=(key,symbol)
                observations[square_at(row,col,self.orientation)]=matches
                if symbol != '.':
                    board.set_piece_at(square_at(row, col, self.orientation), chess.Piece.from_symbol(symbol))
        if uncertain:
            resolved=self._resolve_move(previous_board,observations,uncertain)
            if resolved is None:raise next(iter(uncertain.values()))
            return resolved
        if len(board.pieces(chess.KING, chess.WHITE)) != 1 or len(board.pieces(chess.KING, chess.BLACK)) != 1:
            raise ValueError('Reis não reconhecidos; confira a captura ou calibre novamente.')
        return board.board_fen()
