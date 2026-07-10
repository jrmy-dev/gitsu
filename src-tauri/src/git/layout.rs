use super::types::{CommitInfo, LayoutNode};

/// Greedy swim-lane DAG layout (GitKraken style).
///
/// Input: commits in reverse-chronological order (newest first, y=0).
/// Output: LayoutNode per commit with x (lane) and y (row index).
///
/// Algorithm:
///   - Each lane tracks the SHA it "expects" next (its primary parent).
///   - When a commit is processed:
///     1. Find the lane expecting it → assign that lane's x.
///     2. If none, claim the first free lane (or open a new one).
///     3. Update the lane to expect this commit's primary parent.
///     4. For each secondary parent (merge), reserve a free lane if not yet tracked.
pub fn layout_dag(commits: &[CommitInfo]) -> Vec<LayoutNode> {
    // lanes[i] = Some(sha) means lane i expects that sha next; None = free.
    let mut lanes: Vec<Option<String>> = Vec::new();
    let mut result = Vec::with_capacity(commits.len());

    for (y_idx, commit) in commits.iter().enumerate() {
        let y = y_idx as f32;

        // 1. Find the lane already expecting this commit.
        let lane_idx = find_lane(&lanes, &commit.sha).unwrap_or_else(|| {
            // No lane expected us → new head or orphan.
            let free = lanes.iter().position(|l| l.is_none());
            free.unwrap_or_else(|| {
                lanes.push(None);
                lanes.len() - 1
            })
        });

        // 2. Ensure lanes vector is large enough.
        if lane_idx >= lanes.len() {
            lanes.resize(lane_idx + 1, None);
        }

        // 3. Primary parent continues in same lane; lane becomes free for terminal commits.
        lanes[lane_idx] = commit.parents.first().cloned();

        // 4. Reserve lanes for secondary parents (merge commits) if not yet tracked.
        for parent_sha in commit.parents.iter().skip(1) {
            if find_lane(&lanes, parent_sha).is_none() {
                let free = lanes.iter().position(|l| l.is_none());
                match free {
                    Some(i) => lanes[i] = Some(parent_sha.clone()),
                    None => lanes.push(Some(parent_sha.clone())),
                }
            }
        }

        result.push(LayoutNode {
            sha: commit.sha.clone(),
            x: lane_idx as f32,
            y,
            parents: commit.parents.clone(),
            color_index: lane_idx % 8,
        });
    }

    result
}

fn find_lane(lanes: &[Option<String>], sha: &str) -> Option<usize> {
    lanes.iter().position(|l| l.as_deref() == Some(sha))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn commit(sha: &str, parents: Vec<&str>) -> CommitInfo {
        CommitInfo {
            sha: sha.to_string(),
            parents: parents.into_iter().map(|s| s.to_string()).collect(),
            author: "test".to_string(),
            author_email: "test@test.com".to_string(),
            date: 0,
            message: sha.to_string(),
            message_short: sha.to_string(),
            refs: Vec::new(),
        }
    }

    #[test]
    fn test_empty() {
        let nodes = layout_dag(&[]);
        assert!(nodes.is_empty());
    }

    #[test]
    fn test_linear_chain() {
        // C → B → A  (C newest)
        let commits = vec![
            commit("C", vec!["B"]),
            commit("B", vec!["A"]),
            commit("A", vec![]),
        ];
        let nodes = layout_dag(&commits);
        assert_eq!(nodes.len(), 3);
        // All on same lane (x=0), y increments
        assert_eq!(nodes[0].x, 0.0);
        assert_eq!(nodes[1].x, 0.0);
        assert_eq!(nodes[2].x, 0.0);
        assert_eq!(nodes[0].y, 0.0);
        assert_eq!(nodes[1].y, 1.0);
        assert_eq!(nodes[2].y, 2.0);
    }

    #[test]
    fn test_simple_branch() {
        // M → (B, A);  B → base;  A → base;  base (oldest)
        let commits = vec![
            commit("M", vec!["B", "A"]),
            commit("B", vec!["base"]),
            commit("A", vec!["base"]),
            commit("base", vec![]),
        ];
        let nodes = layout_dag(&commits);
        assert_eq!(nodes.len(), 4);
        // B and A should be on different lanes
        let b_x = nodes.iter().find(|n| n.sha == "B").unwrap().x;
        let a_x = nodes.iter().find(|n| n.sha == "A").unwrap().x;
        assert_ne!(b_x, a_x);
    }

    #[test]
    fn test_diamond_merge() {
        // D → (B, C);  B → A;  C → A;  A
        let commits = vec![
            commit("D", vec!["B", "C"]),
            commit("B", vec!["A"]),
            commit("C", vec!["A"]),
            commit("A", vec![]),
        ];
        let nodes = layout_dag(&commits);
        assert_eq!(nodes.len(), 4);
        let a_x = nodes.iter().find(|n| n.sha == "A").unwrap().x;
        let b_x = nodes.iter().find(|n| n.sha == "B").unwrap().x;
        let c_x = nodes.iter().find(|n| n.sha == "C").unwrap().x;
        // B and C must be on different lanes
        assert_ne!(b_x, c_x);
        // A converges: should be on one of the existing lanes
        assert!(a_x == b_x || a_x == c_x);
    }

    #[test]
    fn test_single_commit() {
        let commits = vec![commit("A", vec![])];
        let nodes = layout_dag(&commits);
        assert_eq!(nodes.len(), 1);
        assert_eq!(nodes[0].x, 0.0);
        assert_eq!(nodes[0].y, 0.0);
    }

    #[test]
    fn test_two_parallel_branches() {
        // Two independent lines: A1→A0 and B1→B0 interleaved
        let commits = vec![
            commit("A1", vec!["A0"]),
            commit("B1", vec!["B0"]),
            commit("A0", vec![]),
            commit("B0", vec![]),
        ];
        let nodes = layout_dag(&commits);
        let a1_x = nodes.iter().find(|n| n.sha == "A1").unwrap().x;
        let b1_x = nodes.iter().find(|n| n.sha == "B1").unwrap().x;
        assert_ne!(a1_x, b1_x);
    }
}
