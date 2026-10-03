use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SemanticSearchResult {
    pub sha: String,
    pub message: String,
    pub author: String,
    pub date: u64,
    pub similarity_score: f32,
    pub reason: String,
}

#[allow(dead_code)]
pub struct EmbeddingsCache {
    embeddings: HashMap<String, Vec<f32>>,
}

#[allow(dead_code)]
impl EmbeddingsCache {
    pub fn new() -> Self {
        EmbeddingsCache {
            embeddings: HashMap::new(),
        }
    }

    pub fn set(&mut self, key: String, embedding: Vec<f32>) {
        self.embeddings.insert(key, embedding);
    }

    pub fn get(&self, key: &str) -> Option<Vec<f32>> {
        self.embeddings.get(key).cloned()
    }
}

// Simple semantic similarity using cosine distance
pub fn cosine_similarity(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() || a.is_empty() {
        return 0.0;
    }

    let dot_product: f32 = a.iter().zip(b.iter()).map(|(x, y)| x * y).sum();
    let norm_a: f32 = a.iter().map(|x| x * x).sum::<f32>().sqrt();
    let norm_b: f32 = b.iter().map(|x| x * x).sum::<f32>().sqrt();

    if norm_a == 0.0 || norm_b == 0.0 {
        return 0.0;
    }

    dot_product / (norm_a * norm_b)
}

// Simple keyword-based embedding (fallback when no external API available)
pub fn simple_embedding(text: &str) -> Vec<f32> {
    let words: Vec<&str> = text.split_whitespace().collect();
    let mut embedding = vec![0.0; 100];

    for word in words {
        let hash = hash_word(word);
        for (i, slot) in embedding.iter_mut().enumerate() {
            if (hash + i as u64) % 100 == i as u64 {
                *slot += 1.0;
            }
        }
    }

    // Normalize
    let norm: f32 = embedding.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm > 0.0 {
        embedding.iter_mut().for_each(|x| *x /= norm);
    }

    embedding
}

fn hash_word(word: &str) -> u64 {
    let mut hash = 5381u64;
    for c in word.bytes() {
        hash = hash.wrapping_mul(33).wrapping_add(c as u64);
    }
    hash
}

pub fn semantic_search(
    query: &str,
    commits: &[(String, String, String, u64)], // (sha, message, author, date)
) -> Vec<SemanticSearchResult> {
    let query_embedding = simple_embedding(query);
    let query_lower = query.to_lowercase();

    let mut results: Vec<(usize, f32, String)> = commits
        .iter()
        .enumerate()
        .map(|(idx, (sha, message, _author, _date))| {
            let message_embedding = simple_embedding(message);
            let similarity = cosine_similarity(&query_embedding, &message_embedding);

            // Boost score if query keywords appear in message
            let mut boosted_similarity = similarity;
            for keyword in query_lower.split_whitespace() {
                if message.to_lowercase().contains(keyword) && keyword.len() > 3 {
                    boosted_similarity = (boosted_similarity + 0.2).min(1.0);
                }
            }

            (idx, boosted_similarity, sha.clone())
        })
        .collect();

    // Sort by similarity score (descending)
    results.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));

    // Convert to SemanticSearchResult
    results
        .into_iter()
        .take(20) // Limit to top 20 results
        .filter(|(_, score, _)| *score > 0.1) // Filter out low scores
        .map(|(idx, score, sha)| {
            let (_, message, author, date) = &commits[idx];
            SemanticSearchResult {
                sha: sha.clone(),
                message: message.clone(),
                author: author.clone(),
                date: *date,
                similarity_score: score,
                reason: format!(
                    "Matched keywords: {}",
                    query_lower
                        .split_whitespace()
                        .filter(|kw| message.to_lowercase().contains(*kw))
                        .collect::<Vec<_>>()
                        .join(", ")
                ),
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_cosine_similarity() {
        let a = vec![1.0, 0.0, 0.0];
        let b = vec![0.0, 1.0, 0.0];
        assert!((cosine_similarity(&a, &b) - 0.0).abs() < 0.01);

        let a = vec![1.0, 0.0, 0.0];
        let b = vec![1.0, 0.0, 0.0];
        assert!((cosine_similarity(&a, &b) - 1.0).abs() < 0.01);
    }

    #[test]
    fn test_simple_embedding() {
        let emb = simple_embedding("test commit message");
        assert_eq!(emb.len(), 100);
    }
}
