import AppKit
import CoreGraphics
import CoreText
import Foundation

let outDir = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "/tmp/accsys-seals"
try FileManager.default.createDirectory(atPath: outDir, withIntermediateDirectories: true)

let sealRed = NSColor(calibratedRed: 0.80, green: 0.11, blue: 0.11, alpha: 0.94)

func savePNG(_ image: NSBitmapImageRep, to path: String) throws {
    guard let data = image.representation(using: .png, properties: [:]) else {
        throw NSError(domain: "SealGen", code: 1)
    }
    try data.write(to: URL(fileURLWithPath: path))
}

func makeCanvas(width: Int, height: Int, draw: (CGContext) -> Void) -> NSBitmapImageRep {
    let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: width,
        pixelsHigh: height,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
    )!
    NSGraphicsContext.saveGraphicsState()
    let nsCtx = NSGraphicsContext(bitmapImageRep: rep)!
    NSGraphicsContext.current = nsCtx
    let cg = nsCtx.cgContext
    cg.clear(CGRect(x: 0, y: 0, width: width, height: height))
    draw(cg)
    NSGraphicsContext.restoreGraphicsState()
    return rep
}

func drawCenteredText(_ text: String, in rect: CGRect, fontName: String, size: CGFloat, color: NSColor, tracking: CGFloat = 0) {
    let font = NSFont(name: fontName, size: size) ?? NSFont.boldSystemFont(ofSize: size)
    let style = NSMutableParagraphStyle()
    style.alignment = .center
    let attrs: [NSAttributedString.Key: Any] = [
        .font: font,
        .foregroundColor: color,
        .paragraphStyle: style,
        .kern: tracking
    ]
    let attrStr = NSAttributedString(string: text, attributes: attrs)
    let strSize = attrStr.size()
    let drawRect = CGRect(
        x: rect.midX - strSize.width / 2,
        y: rect.midY - strSize.height / 2,
        width: strSize.width,
        height: strSize.height
    )
    attrStr.draw(in: drawRect)
}

// 1. 公司登記大章 (Square 30x30mm -> 600x600px, 4 columns x 3 chars: 台灣智 / 慧駕駛 / 股份有 / 限公司, right-to-left traditional seal order)
let bigSeal = makeCanvas(width: 600, height: 600) { cg in
    cg.setStrokeColor(sealRed.cgColor)
    cg.setLineWidth(20)
    cg.stroke(CGRect(x: 24, y: 24, width: 552, height: 552))
    cg.setLineWidth(5)
    cg.stroke(CGRect(x: 46, y: 46, width: 508, height: 508))

    // Traditional right-to-left vertical columns: Col3(right) -> Col0(left)
    let columns = [
        ["台", "灣", "智"],
        ["慧", "駕", "駛"],
        ["股", "份", "有"],
        ["限", "公", "司"]
    ]
    let innerLeft: CGFloat = 62
    let innerWidth: CGFloat = 476
    let colW = innerWidth / 4.0
    let rowH: CGFloat = 476.0 / 3.0

    for (colIdx, chars) in columns.enumerated() {
        // Right-to-left column placement
        let x = innerLeft + CGFloat(3 - colIdx) * colW
        for (rowIdx, ch) in chars.enumerated() {
            // Top-to-bottom in AppKit coordinates (y=0 is bottom)
            let y = 62 + CGFloat(2 - rowIdx) * rowH
            let cell = CGRect(x: x, y: y, width: colW, height: rowH)
            drawCenteredText(ch, in: cell, fontName: "STSongti-TC-Bold", size: 118, color: sealRed)
        }
    }
}
try savePNG(bigSeal, to: "\(outDir)/company-big-seal.png")

// 2. 負責人小章 (Square 16x16mm -> 420x420px: 陳維 / 隆印 right-to-left)
let smallSeal = makeCanvas(width: 420, height: 420) { cg in
    cg.setStrokeColor(sealRed.cgColor)
    cg.setLineWidth(16)
    let outer = NSBezierPath(roundedRect: NSRect(x: 20, y: 20, width: 380, height: 380), xRadius: 18, yRadius: 18)
    outer.lineWidth = 16
    sealRed.setStroke()
    outer.stroke()

    let inner = NSBezierPath(roundedRect: NSRect(x: 38, y: 38, width: 344, height: 344), xRadius: 10, yRadius: 10)
    inner.lineWidth = 4
    inner.stroke()

    // Right column: 陳 / 維, Left column: 隆 / 印
    let cols = [["陳", "維"], ["隆", "印"]]
    let colW: CGFloat = 164
    let rowH: CGFloat = 164
    for (cIdx, chars) in cols.enumerated() {
        let x: CGFloat = 46 + CGFloat(1 - cIdx) * colW
        for (rIdx, ch) in chars.enumerated() {
            let y: CGFloat = 46 + CGFloat(1 - rIdx) * rowH
            drawCenteredText(ch, in: CGRect(x: x, y: y, width: colW, height: rowH), fontName: "STKaitiTC-Bold", size: 132, color: sealRed)
        }
    }
}
try savePNG(smallSeal, to: "\(outDir)/representative-small-seal.png")

// 3. 合約專用章 (Oval 42x30mm -> 840x600px)
let contractSeal = makeCanvas(width: 840, height: 600) { cg in
    cg.setStrokeColor(sealRed.cgColor)
    cg.setLineWidth(18)
    cg.strokeEllipse(in: CGRect(x: 24, y: 24, width: 792, height: 552))
    cg.setLineWidth(5)
    cg.strokeEllipse(in: CGRect(x: 46, y: 46, width: 748, height: 508))

    // Divider lines
    cg.setLineWidth(4)
    cg.move(to: CGPoint(x: 115, y: 385))
    cg.addLine(to: CGPoint(x: 725, y: 385))
    cg.move(to: CGPoint(x: 115, y: 215))
    cg.addLine(to: CGPoint(x: 725, y: 215))
    cg.strokePath()

    drawCenteredText("台灣智慧駕駛股份有限公司", in: CGRect(x: 90, y: 395, width: 660, height: 95), fontName: "STSongti-TC-Bold", size: 46, color: sealRed, tracking: 2)
    drawCenteredText("★ 合 約 專 用 章 ★", in: CGRect(x: 80, y: 230, width: 680, height: 140), fontName: "STSongti-TC-Bold", size: 64, color: sealRed, tracking: 4)
    drawCenteredText("統一編號：50773141", in: CGRect(x: 120, y: 105, width: 600, height: 90), fontName: "STHeitiTC-Medium", size: 36, color: sealRed, tracking: 3)
}
try savePNG(contractSeal, to: "\(outDir)/contract-seal.png")

// 4. 統一發票專用章 (Rectangular 46x30mm -> 920x600px, classic Taiwan Uniform Invoice Stamp)
let invoiceSeal = makeCanvas(width: 920, height: 600) { cg in
    cg.setStrokeColor(sealRed.cgColor)
    cg.setLineWidth(16)
    cg.stroke(CGRect(x: 20, y: 20, width: 880, height: 560))
    cg.setLineWidth(5)
    cg.stroke(CGRect(x: 38, y: 38, width: 844, height: 524))

    // Internal horizontal dividers (4 bands)
    cg.setLineWidth(4)
    let ys: [CGFloat] = [165, 290, 430]
    for y in ys {
        cg.move(to: CGPoint(x: 38, y: y))
        cg.addLine(to: CGPoint(x: 882, y: y))
    }
    cg.strokePath()

    drawCenteredText("台灣智慧駕駛股份有限公司", in: CGRect(x: 50, y: 435, width: 820, height: 120), fontName: "STSongti-TC-Bold", size: 54, color: sealRed, tracking: 3)
    drawCenteredText("統一編號：5 0 7 7 3 1 4 1", in: CGRect(x: 50, y: 295, width: 820, height: 130), fontName: "STHeitiTC-Medium", size: 50, color: sealRed, tracking: 4)
    drawCenteredText("新北市三重區重新路四段97號4樓・TEL:(02)2988-0928", in: CGRect(x: 50, y: 170, width: 820, height: 115), fontName: "STHeitiTC-Medium", size: 30, color: sealRed, tracking: 1)
    drawCenteredText("統 一 發 票 專 用 章", in: CGRect(x: 50, y: 44, width: 820, height: 115), fontName: "STSongti-TC-Bold", size: 56, color: sealRed, tracking: 10)
}
try savePNG(invoiceSeal, to: "\(outDir)/invoice-seal.png")

// 5. 跨頁騎縫章 (Tall Oval 20x38mm -> 440x836px, symmetrical left/right so splitting across page seam looks authentic!)
let perfSeal = makeCanvas(width: 440, height: 836) { cg in
    cg.setStrokeColor(sealRed.cgColor)
    cg.setLineWidth(16)
    cg.strokeEllipse(in: CGRect(x: 22, y: 22, width: 396, height: 792))
    cg.setLineWidth(5)
    cg.strokeEllipse(in: CGRect(x: 42, y: 42, width: 356, height: 752))

    // Center vertical dashed guide + two vertical columns so BOTH left & right page halves show clear characters!
    let rightChars = ["台", "灣", "智", "駕"]
    let leftChars = ["騎", "縫", "印", "信"]
    let startY: CGFloat = 140
    let stepY: CGFloat = 140
    for i in 0..<4 {
        let y = startY + CGFloat(3 - i) * stepY
        drawCenteredText(rightChars[i], in: CGRect(x: 225, y: y, width: 140, height: 130), fontName: "STSongti-TC-Bold", size: 84, color: sealRed)
        drawCenteredText(leftChars[i], in: CGRect(x: 75, y: y, width: 140, height: 130), fontName: "STSongti-TC-Bold", size: 84, color: sealRed)
    }
}
try savePNG(perfSeal, to: "\(outDir)/perforation-seal.png")

print("Generated 5 seals in \(outDir)")
exit(0)
