from .frameanno_node import FrameAnnoReviewNode

NODE_CLASS_MAPPINGS = {
    "FrameAnnoReviewNode": FrameAnnoReviewNode,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "FrameAnnoReviewNode": "FrameAnno Video Review (HITL)",
}

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS"]
