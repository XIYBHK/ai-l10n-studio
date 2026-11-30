// AI 供应商架构模块

pub(crate) mod builtin_catalog;
pub mod cost_calculator;
pub(crate) mod model_discovery;
pub mod model_info;
pub mod provider;

// 重新导出核心类型
pub use cost_calculator::{CostBreakdown, CostCalculator};
pub use model_info::ModelInfo;
pub use provider::ProviderInfo; // 只导出对外公开的类型
