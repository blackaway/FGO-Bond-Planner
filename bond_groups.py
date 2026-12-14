"""Bounded interchangeable rosters, with concrete identities restored at scoring."""
from collections import Counter


class RosterGroups:
    def __init__(self, classes, optional_seats, form_keys, matching_forms):
        self.peers = {}
        self.capacity = {}
        self.removed = set()
        self.form_keys = form_keys
        self.matching_forms = matching_forms
        for members in classes:
            leader = members[0]
            limit = min(optional_seats, len(members))
            self.capacity[leader] = limit
            self.removed.update(members[1:] if limit else members)
            if len(members) > 1:
                self.peers.update(dict.fromkeys(members, members))

    def size(self, sid):
        return self.capacity.get(sid, 1)

    def available(self, leaders, used):
        for sid in leaders:
            if sid not in used:
                yield sid
            elif sid in self.peers:
                for other in self.peers[sid][1:]:
                    if other not in used:
                        yield other
                        break

    def translate(self, sid, form, target):
        if target == sid:
            return form
        return self.matching_forms[target][self.form_keys[sid, form]]

    def hints(self, team, support):
        result = Counter()
        for index, slot in enumerate(team):
            if slot and index != support:
                sid = slot["id"]
                leader = self.peers.get(sid, (sid,))[0]
                result[leader, self.translate(sid, slot.get("form", 0), leader), index < 3] += 1
        return result

    def restore(self, selected):
        used = Counter()
        for leader, form, front in selected:
            sid = self.peers.get(leader, (leader,))[used[leader]]
            used[leader] += 1
            yield sid, self.translate(leader, form, sid), front
