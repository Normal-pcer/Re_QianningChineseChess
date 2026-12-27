import { pieces, Piece } from "./piece.js";
import { PositionedItem } from "./positionedItem.js";

// 用于计算屏幕坐标的量
var gameboardRealWidth: number;
var gameboardRealHeight: number;
var gameboardLeftTopX: number;
var gameboardLeftTopY: number;
var gameboardGridWidthPx: number;
var gameboardGridHeightPx: number;
var gameboardImageWidth: number;
var gameboardImageHeight: number;
const gameboardGridWidth = 9;
const gameboardGridHeight = 10;
const gameboardImageMarginTop = 39 / 603;
const gameboardImageMarginLeft = 39 / 545;
const gameboardImageMarginRight = 35 / 545;
const gameboardImageMarginBottom = 44 / 603;

export class Position extends PositionedItem {
    /**
     * 屏幕坐标的X轴，单位为像素。
     * 请不要直接访问这个值，而是通过screenX访问器访问，否则可能会获得未更新的坐标或NaN。
     */
    private _screenX: number = NaN;
    /**
     * 屏幕坐标的Y轴，单位为像素。
     * 请不要直接访问这个值，而是通过screenY访问器访问，否则可能会获得未更新的坐标或NaN。
     */
    private _screenY: number = NaN;
    /**
     * 网格坐标的X轴，单位为格点。
     * 网格坐标不会随着屏幕坐标的变化而变化。
     * 构造函数会自动将屏幕坐标转换为网格坐标，所以该值实际上不会为NaN。
     */
    x: number = NaN;
    /**
     * 网格坐标的Y轴，单位为格点。
     * 网格坐标不会随着屏幕坐标的变化而变化。
     * 构造函数会自动将屏幕坐标转换为网格坐标，所以该值实际上不会为NaN。
     */
    y: number = NaN;

    constructor(x: number, y: number, grid = true) {
        super();
        if (grid) {
            this.fromGrid(x, y);
        } else {
            this.fromScreen(x, y);
        }
    }

    /**
     * 重新计算棋盘的大小，以进行正确的坐标转换。
     * 该方法会在查询屏幕坐标时自动调用，无需手动调用。
     */
    static _calculateGameboardSize = () => {
        // 读取棋盘图片实际显示大小
        let gameboardImage = document.querySelector("#gameboard .background img") as HTMLImageElement;

        gameboardImageWidth = gameboardImage.width;
        gameboardImageHeight = gameboardImage.height;

        // 不计图片边距的大小
        gameboardRealWidth = gameboardImageWidth * (1 - gameboardImageMarginLeft - gameboardImageMarginRight);
        gameboardRealHeight = gameboardImageHeight * (1 - gameboardImageMarginTop - gameboardImageMarginBottom);

        // 获取棋盘左上角格点实际位置（像素）
        gameboardLeftTopX = gameboardImage.offsetLeft + gameboardImageMarginLeft * gameboardImageWidth;
        gameboardLeftTopY = gameboardImage.offsetTop + gameboardImageMarginTop * gameboardImageHeight;

        // 获取棋盘格点实际大小（像素）
        gameboardGridWidthPx = gameboardRealWidth / (gameboardGridWidth - 1);
        gameboardGridHeightPx = gameboardRealHeight / (gameboardGridHeight - 1);
    };

    static of(source: PositionedItem) {
        return new Position(source.x, source.y, true);
    }

    fromScreen(x: number, y: number) {
        this._screenX = x;
        this._screenY = y;
        let leftClientDistance = this._screenX - gameboardLeftTopX;
        let bottomClientDistance = this._screenY - gameboardLeftTopY;
        let topClientDistance = gameboardRealHeight - bottomClientDistance;
        this.x = leftClientDistance / gameboardGridWidthPx;
        this.y = topClientDistance / gameboardGridHeightPx;
    }

    fromGrid(x: number, y: number) {
        this.x = x;
        this.y = y;
    }

    _calculateGridPos() {
        // 根据实际坐标计算网格坐标
        let leftClientDistance = this._screenX - gameboardLeftTopX;
        let bottomClientDistance = this._screenY - gameboardLeftTopY;
        let topClientDistance = gameboardRealHeight - bottomClientDistance;
        this.x = leftClientDistance / gameboardGridWidthPx;
        this.y = topClientDistance / gameboardGridHeightPx;
    }

    _calculateScreenPos() {
        // 根据网格坐标计算实际坐标
        let leftClientDistance = this.x * gameboardGridWidthPx;
        let topClientDistance = gameboardRealHeight - this.y * gameboardGridHeightPx;
        this._screenX = leftClientDistance + gameboardLeftTopX;
        this._screenY = topClientDistance + gameboardLeftTopY;
    }

    getGridPos() {
        return [this.x, this.y];
    }

    getScreenPos() {
        this._calculateScreenPos();
        return [this._screenX, this._screenY];
    }

    get screenX() {
        this._calculateScreenPos();
        return this._screenX;
    }
    get screenY() {
        this._calculateScreenPos();
        return this._screenY;
    }

    nearby(other: Position, distance = null) {
        if (distance === null) return this.equals(other);
        else return this.squareEuclideanDistance(other) < distance * distance;
    }

    /** 是否为「方格内部」的半整数坐标（x、y 均带 .5，表示位于空之隙）。 */
    isVoidInterior(): boolean {
        return isHalfIntegerValue(this.x) && isHalfIntegerValue(this.y);
    }

    /** 是否为棋盘上的整数格点坐标。 */
    isIntegerGridPos(): boolean {
        return Number.isInteger(this.x) && Number.isInteger(this.y) && this.x >= 0 && this.x <= 8 && this.y >= 0 && this.y <= 9;
    }

    manhattanDistance(other: Position) {
        return Math.abs(this.x - other.x) + Math.abs(this.y - other.y);
    }
    squareEuclideanDistance(other: Position) {
        return Math.pow(this.x - other.x, 2) + Math.pow(this.y - other.y, 2);
    }
    euclideanDistance(other: Position) {
        return Math.sqrt(this.squareEuclideanDistance(other));
    }
    chebyshevDistance(other: Position) {
        return Math.max(Math.abs(this.x - other.x), Math.abs(this.y - other.y));
    }

    /**
     * @param toZero 为true时，正偏移将倾向于远离0，而非数值更大
     * @returns
     */
    integerGrid(offsetX = 0, offsetY = 0, toZero = false) {
        if (toZero) {
            offsetX *= Math.sign(this.x);
            offsetY *= Math.sign(this.y);
        }
        return new Position(Math.floor(this.x + 0.5 + offsetX), Math.floor(this.y + 0.5 + offsetY));
    }

    equals(other: Position) {
        return this.x == other.x && this.y == other.y;
    }

    add(other: PositionedItem) {
        return new Position(this.x + other.x, this.y + other.y, true);
    }

    get owner(): Piece | null {
        for (let piece of pieces) {
            if (!piece.dead && piece.position.x == this.x && piece.position.y == this.y) {
                return piece;
            }
        }
        return null;
    }

    /** 精确坐标（不取整）上的存活棋子；用于方格内部半整数位置。 */
    get exactOwner(): Piece | null {
        for (let piece of pieces) {
            if (
                !piece.dead &&
                Math.abs(piece.position.x - this.x) < 1e-6 &&
                Math.abs(piece.position.y - this.y) < 1e-6
            ) {
                return piece;
            }
        }
        return null;
    }

    toString() {
        if (this.isIntegerGridPos()) {
            let letterX = String.fromCharCode("A".charCodeAt(0) + this.x);
            let numberY = this.y.toString();
            return letterX + numberY;
        }
        if (
            this.isVoidInterior() &&
            this.x >= 0.5 &&
            this.x <= 7.5 &&
            this.y >= 0.5 &&
            this.y <= 8.5
        ) {
            // 半格 x 用右侧相邻列的小写字母表示：0.5→b、1.5→c …… 7.5→i；y 直接保留小数。
            const letterX = String.fromCharCode("a".charCodeAt(0) + Math.floor(this.x) + 1);
            const numberY = Number(this.y.toFixed(1)).toString();
            return letterX + numberY;
        }
        return `(${this.x}, ${this.y})`;
    }
}

export function isHalfIntegerValue(value: number): boolean {
    if (!Number.isFinite(value)) return false;
    return Math.abs(value - Math.floor(value) - 0.5) < 1e-6;
}
