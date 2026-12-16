import { Player } from "./player.js";
import { world } from "./world.js";
export class Team {
    static Red = "red";
    static Black = "black";
    static None = "none";
    static enemy(to) {
        switch (to) {
            case Team.Red:
                return Team.Black;
            case Team.Black:
                return Team.Red;
            default:
                return Team.None;
        }
    }
}
function ensurePlayers() {
    for (const team of [Team.Red, Team.Black, Team.None]) {
        if (!world.players[team])
            world.players[team] = new Player(team);
    }
}
export function getPlayerFromTeam(team) {
    ensurePlayers();
    return world.players[team] ?? world.players[Team.None];
}
//# sourceMappingURL=team.js.map