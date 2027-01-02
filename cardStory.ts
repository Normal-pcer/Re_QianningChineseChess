/**
 * 卡牌故事。
 *
 * 按卡牌 id 索引，选中卡牌进入「选择对象」阶段时展示在悬浮大卡底部。
 * 文本保留原始换行与标点；未收录的卡牌统一使用占位文案。
 * 单独放在零依赖模块中，避免卡牌、玩家与展示层互相循环引用。
 */

export interface CardStory {
    /** 故事正文，按原始换行渲染。 */
    text: string;
    /** 尚未撰写正式故事、使用占位文案时为 true。 */
    isPlaceholder: boolean;
}

const CARD_STORIES: Record<string, string> = {
    // 「噬生之人」
    devourPerson: [
        "飞鸟终将落下，火焰终将熄灭，新芽终将凋零。",
        "至于家国覆灭，生灵涂炭……",
        "无所谓，于他而言早已不是第一次。",
        "须知一切尽毁是万物的肇始。",
    ].join("\n"),
    // 「渎死之人」
    desecrationPerson: [
        "「生」不可永恒持续，「死」亦非不可亵渎。",
        "「死」将生命化作灰烬，「生」的微光仍在闪烁。",
        "最后在烈焰中浴火重生。",
        "灰烬中如果留下了最初的心，那他就达成了///的真实。",
    ].join("\n"),
    // 「逆时之人」
    retrogradePerson: [
        "「时间」，从来不讲道理。",
        "时间流转，如同贪婪的盗贼，剥夺着世间之人的希望。",
        "逆转时间，才能摆脱「命运」的桎梏，夺回本该属于我们的希望……",
        "告诉他——风向，是由人们决定的。",
    ].join("\n"),
    // 「裂空之人」
    crackPerson: [
        "海中的游鱼离不开水的浸泡，地上的走兽永远被重力束缚。",
        "人们总以为世界是自由的，却无法决定自己的下一步。",
        "暴虐的神明，让本应联通的世界，成为一条条经纬。",
        "揭开表象，那深不可测的裂隙，是世界的真貌。",
    ].join("\n"),
    // 「忍俊不禁」
    superLaughing: "「此为赐福。你手脚应受禁锢，不得作恶。」",
    // 「决意流搏」
    determinedResistance: [
        "有人说，胜利是七分的力量和三分的坚毅。",
        "如果缺少力量，那就用「勇气」补足吧。",
    ].join("\n"),
    // 「威震四方」
    areaGun: [
        "相传，曾有人用火炮使千年古城一夜倾覆。",
        "当然，这只是传说。",
    ].join("\n"),
    // 「高射炮」
    highGun: [
        "守城者在城墙之外又筑起了一道新的城墙，以抵御炮火。",
        "他思索了片刻。",
        "「如果炮弹不能穿透这防线，就让它贯穿星辰。」",
    ].join("\n"),
    // 「一马平川」
    limitlessHorse: [
        "山川、江河、险关、绝路……人们在地图上绘制出无数界限。",
        "所幸，马儿并不识字。",
    ].join("\n"),
    // 「力量药水」
    streangthPotion: [
        "凭借这一瓶药剂，就可以成为传说中的英雄？",
        "「当然不能……」",
        "「除非，你已经有了成为『英雄』的理由」",
    ].join("\n"),
    // 「再生药水」
    regenerationPotion: [
        "医者曾在寸草不生的战场上种下一株幼苗。",
        "多年以后，他回到这里，发现此处已经是一片树林。",
        "「生命自有其延续的方式，只是人们常常缺乏等待的耐心。」",
    ].join("\n"),
    // 「剧毒药水」
    potionPotion: [
        "法师与死神之间，似乎有着某种不为人知的约定。",
        "无论毒素如何侵蚀生命，最后一息始终会被留下。",
        "那不是他应当取走的东西。",
    ].join("\n"),
    // 「虚弱药水」
    weaknessPotion: [
        "那位武人一生之中从未有过败绩。",
        "他不需要最锋利的长剑，不需要最坚固的铠甲。",
        "他只需要让眼前的敌人，再也无力举起武器。",
    ].join("\n"),
    // 「横冲直撞」
    rampage: "「不知道，和我的钢铁洪流说去吧。」",
    // 「戴钟之鼎」
    withBellAndTripod: [
        "先王的宝鼎，庙堂的金钟。",
        "它们并不能借来什么神力，但是，「信仰」是有重量的。",
    ].join("\n"),
    // 「移花接木」
    grafting: [
        "很多人都能做到「有福同享」，但能做到「有难同当」的人却是寥寥。",
        "也许是错觉，正是因为这种力量，连痛苦都减少了很多。",
    ].join("\n"),
    // 「马踏连营」
    cavalryRaid: [
        "古代的将军曾经被困在万军之中，无法脱身。",
        "在生命的最后一刻，他发出了最后一声嗟叹，与自己最爱的战马告别。",
    ].join("\n"),
    // 「一飞冲天」
    skyRocket: [
        "很久以前，人们就在想象，能不能乘坐炮弹飞到天上去。",
        "后来发现……真的可以做到。"
    ].join("\n"),
    // 「幻影」
    phantom: [
        "曾有人宣称，世间之人看见的真相，不过是虚妄的幻影。",
        "不过，说出这话的人，最终也变成了一道幻影。",
    ].join("\n"),
};

/** 加强 / 延长药水暂时与原始药水共用同一篇故事。 */
const CARD_STORY_ALIASES: Record<string, string> = {
    strengthPotionEnhanced: "streangthPotion",
    strengthPotionExtended: "streangthPotion",
    potionPotionEnhanced: "potionPotion",
};

/** 其他卡牌（待更新故事）的占位文案。 */
export const DEFAULT_CARD_STORY = "一张破旧的卡牌，里面流转着故去的记忆。";

export function getCardStory(cardId: string): CardStory {
    const resolvedId = CARD_STORY_ALIASES[cardId] ?? cardId;
    const text = CARD_STORIES[resolvedId];
    if (text !== undefined) return { text, isPlaceholder: false };
    return { text: DEFAULT_CARD_STORY, isPlaceholder: true };
}

/** 供自测检查哪些卡牌已经写了正式故事（含共用原始故事的加强 / 延长药水）。 */
export function listCardStoryIds(): string[] {
    return [...Object.keys(CARD_STORIES), ...Object.keys(CARD_STORY_ALIASES)];
}
